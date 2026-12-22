/** Test harness: a real server (Fastify + ws) on a random port, backed by PGlite + MemoryBus. */
import WebSocket from 'ws';
import { buildApp, type BuiltApp } from '../server/src/app';
import { loadConfig, type Config } from '../server/src/config';
import { createPgliteDb } from '../server/src/db';
import { MemoryBus } from '../server/src/bus/memory';

export interface TestServer {
  built: BuiltApp;
  base: string;
  wsBase: string;
  config: Config;
  close(): Promise<void>;
}

export async function startTestServer(env: Record<string, string> = {}): Promise<TestServer> {
  const config = loadConfig({
    NODE_ENV: 'test',
    SIM_INTERVAL_MS: '300',
    ADMIN_PASSWORD: 'admin-test-pass',
    FAN_PASSWORD: 'fan-test-pass',
    JWT_SECRET: 'test-secret-test-secret-test-secret-123',
    SIM_SEED_SECRET: 'test-seed',
    ...env,
  });
  const db = await createPgliteDb();
  const bus = new MemoryBus();
  const built = await buildApp(config, db, bus);
  await built.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = built.app.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    built,
    config,
    base: `http://127.0.0.1:${port}`,
    wsBase: `ws://127.0.0.1:${port}`,
    async close() {
      await built.shutdown();
      await db.close();
    },
  };
}

export async function api(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

export async function login(base: string, email: string, password: string): Promise<string> {
  const r = await api(base, 'POST', '/api/auth/login', { email, password });
  if (r.status !== 200) throw new Error(`login failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.token;
}

/** A WebSocket client that records every message. */
export function wsClient(url: string) {
  const ws = new WebSocket(url);
  const messages: any[] = [];
  // `_rx` = local receive time, used to measure fan-out latency against ball.ts
  ws.on('message', (d) => messages.push({ ...JSON.parse(String(d)), _rx: Date.now() }));
  const opened = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  return {
    ws,
    messages,
    opened,
    balls: () => messages.filter((m) => m.type === 'ball'),
    async waitFor(pred: (msgs: any[]) => boolean, timeoutMs = 10_000): Promise<void> {
      const start = Date.now();
      while (!pred(messages)) {
        if (Date.now() - start > timeoutMs) throw new Error(`timeout; got ${messages.length} messages`);
        await sleep(20);
      }
    },
    close: () => ws.close(),
  };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
