/** Seeded accounts: the admin, two shared test fans, labelled bots, and the smoke-test user. */
import { randomBytes, randomUUID } from 'node:crypto';
import type { Config } from '../config';
import type { Db } from '../db';
import { hashPassword, verifyPassword } from '../auth/passwords';

export const TEST_FAN_EMAILS = ['fan1@krikbuzz.test', 'fan2@krikbuzz.test'];
export const SMOKE_EMAIL = 'smoke@krikbuzz.test';
export const BOT_NAMES = ['PitchBot', 'CoverDriveBot', 'YorkerBot'];

async function ensureUser(
  db: Db,
  u: { email: string; name: string; password: string; role?: 'fan' | 'admin'; isBot?: boolean; isTest?: boolean },
): Promise<void> {
  const existing = await db.query<{ id: string; password_hash: string }>('SELECT id, password_hash FROM users WHERE email = $1', [u.email]);
  if (existing.length) {
    // If the configured password was rotated, update the hash and revoke old tokens.
    if (!u.isBot && !(await verifyPassword(u.password, existing[0].password_hash))) {
      await db.query('UPDATE users SET password_hash = $2, token_version = token_version + 1 WHERE id = $1', [
        existing[0].id,
        await hashPassword(u.password),
      ]);
    }
    return;
  }
  await db.query(
    `INSERT INTO users (id, email, name, password_hash, role, is_bot, is_test) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (email) DO NOTHING`,
    [randomUUID(), u.email, u.name, await hashPassword(u.password), u.role ?? 'fan', u.isBot ?? false, u.isTest ?? false],
  );
}

export async function seedUsers(db: Db, config: Config): Promise<void> {
  await ensureUser(db, { email: config.adminEmail, name: 'Match Admin', password: config.adminPassword, role: 'admin' });
  await ensureUser(db, { email: TEST_FAN_EMAILS[0], name: 'Test Fan One', password: config.fanPassword });
  await ensureUser(db, { email: TEST_FAN_EMAILS[1], name: 'Test Fan Two', password: config.fanPassword });
  await ensureUser(db, { email: SMOKE_EMAIL, name: 'Smoke Test', password: config.fanPassword, isTest: true });
  for (const name of BOT_NAMES) {
    // Bots can never log in: their password is random and discarded.
    await ensureUser(db, { email: `${name.toLowerCase()}@bots.krikbuzz.test`, name, password: randomBytes(24).toString('hex'), isBot: true });
  }
}

/** Seeded accounts that the public admin login must never be able to mute or lock out. */
export function protectedEmails(config: Config): string[] {
  return [config.adminEmail, ...TEST_FAN_EMAILS, SMOKE_EMAIL];
}
