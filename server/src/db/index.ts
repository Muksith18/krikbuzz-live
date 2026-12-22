/**
 * A deliberately tiny database interface: raw SQL in, rows out.
 * - Production: node-postgres Pool (real Postgres 16).
 * - Tests / local dev without Postgres: PGlite (Postgres compiled to WASM, in-process).
 * The same SQL runs on both, so tests exercise the real queries.
 */
import pg from 'pg';
import { MIGRATIONS } from './migrations';

export interface Queryable {
  query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Run a multi-statement script (migrations). */
  exec(sql: string): Promise<void>;
}

export interface Db extends Queryable {
  kind: 'pg' | 'pglite';
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

// BIGINT (int8) -> JS number. Our bigints (ids, epochs) stay far below 2^53.
pg.types.setTypeParser(20, (v) => Number.parseInt(v, 10));

export function createPgDb(connectionString: string, max = 10): Db {
  const pool = new pg.Pool({ connectionString, max, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 });
  pool.on('error', (err) => console.error('[db] idle client error', err.message));
  const wrap = (c: pg.Pool | pg.PoolClient): Queryable => ({
    async query(sql, params) {
      const r = await c.query(sql, params as any[]);
      return r.rows;
    },
    async exec(sql) {
      await c.query(sql);
    },
  });
  return {
    kind: 'pg',
    ...wrap(pool),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(wrap(client));
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    async ping() {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    },
    close: () => pool.end(),
  };
}

export async function createPgliteDb(dataDir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(dataDir);
  await db.waitReady;
  // PGlite is a single connection, so we serialise transactions with a promise chain.
  let chain: Promise<unknown> = Promise.resolve();
  const wrap = (c: { query: Function; exec: Function }): Queryable => ({
    async query(sql, params) {
      const r = await c.query(sql, params);
      return r.rows;
    },
    async exec(sql) {
      await c.exec(sql);
    },
  });
  const base = wrap(db as any);
  return {
    kind: 'pglite',
    query: (sql, params) => chain.then(() => base.query(sql, params)) as any,
    exec: (sql) => chain.then(() => base.exec(sql)),
    tx(fn) {
      const run = chain.then(() => db.transaction((t: any) => fn(wrap(t))));
      chain = run.catch(() => {});
      return run as any;
    },
    async ping() {
      return true;
    },
    close: () => db.close(),
  };
}

export async function migrate(db: Db): Promise<void> {
  await db.tx(async (q) => {
    // Transaction-scoped advisory lock: only one replica migrates at a time.
    await q.query('SELECT pg_advisory_xact_lock(424242)');
    await q.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
    );
    const done = new Set((await q.query<{ id: number }>('SELECT id FROM schema_migrations')).map((r) => r.id));
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await q.exec(m.sql);
      await q.query('INSERT INTO schema_migrations (id, name) VALUES ($1, $2)', [m.id, m.name]);
    }
  });
}

export function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}
