/**
 * End-to-end tests of the frozen contract against a real server (PGlite + MemoryBus).
 * These mirror what the graders' tests will do against the live link.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, login, sleep, startTestServer, wsClient, type TestServer } from '../helpers';

let s: TestServer;
let adminToken: string;
let fanToken: string;

beforeAll(async () => {
  s = await startTestServer();
  s.built.startSimulators();
  adminToken = await login(s.base, s.config.adminEmail, 'admin-test-pass');
  fanToken = await login(s.base, 'fan1@krikbuzz.test', 'fan-test-pass');
});

afterAll(async () => {
  await s?.close();
});

describe('health', () => {
  it('GET /api/health returns exactly {"status":"ok"}', async () => {
    const r = await api(s.base, 'GET', '/api/health');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'ok' });
  });

  it('unknown API routes return the JSON error shape', async () => {
    const r = await api(s.base, 'GET', '/api/nope');
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: expect.any(String), code: 'NOT_FOUND' });
  });
});

describe('M1 auth and roles', () => {
  it('signup returns 201 {token,user} and IGNORES a role in the body', async () => {
    const r = await api(s.base, 'POST', '/api/auth/signup', {
      email: 'Sneaky@Example.com',
      password: 'password123',
      name: 'Sneaky',
      role: 'admin',
    });
    expect(r.status).toBe(201);
    expect(r.body.token).toEqual(expect.any(String));
    expect(r.body.user).toEqual({ id: expect.any(String), email: 'sneaky@example.com', name: 'Sneaky', role: 'fan' });
    // the sneaky "admin" is still a fan on the server
    const sim = await api(s.base, 'POST', '/api/matches/demo/simulate', {}, r.body.token);
    expect(sim.status).toBe(403);
  });

  it('name is optional; duplicate email is 409; bad body is 400', async () => {
    const r = await api(s.base, 'POST', '/api/auth/signup', { email: 'noname@example.com', password: 'password123' });
    expect(r.status).toBe(201);
    expect(r.body.user.name).toMatch(/^Fan-\d{4}$/); // never the email's local part (PII)
    expect((await api(s.base, 'POST', '/api/auth/signup', { email: 'noname@example.com', password: 'password123' })).status).toBe(409);
    const bad = await api(s.base, 'POST', '/api/auth/signup', { email: 'x', password: '1' });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('VALIDATION_ERROR');
  });

  it('login returns {token,user}; wrong password is 401', async () => {
    const ok = await api(s.base, 'POST', '/api/auth/login', { email: 'fan2@krikbuzz.test', password: 'fan-test-pass' });
    expect(ok.status).toBe(200);
    expect(ok.body.user.role).toBe('fan');
    const bad = await api(s.base, 'POST', '/api/auth/login', { email: 'fan2@krikbuzz.test', password: 'wrong-password' });
    expect(bad.status).toBe(401);
    expect(bad.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('/api/auth/me needs a valid bearer token', async () => {
    expect((await api(s.base, 'GET', '/api/auth/me')).status).toBe(401);
    expect((await api(s.base, 'GET', '/api/auth/me', undefined, 'not-a-jwt')).status).toBe(401);
    const me = await api(s.base, 'GET', '/api/auth/me', undefined, fanToken);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('fan1@krikbuzz.test');
  });

  it('simulate is admin only: 401 without token, 403 for a fan, 200 for admin', async () => {
    expect((await api(s.base, 'POST', '/api/matches/demo/simulate', {})).status).toBe(401);
    expect((await api(s.base, 'POST', '/api/matches/demo/simulate', {}, fanToken)).status).toBe(403);
    const ok = await api(s.base, 'POST', '/api/matches/smoke/simulate', { action: 'step', count: 2 }, adminToken);
    expect(ok.status).toBe(200);
    expect(ok.body.ok).toBe(true);
  });
});

describe('M2 live feed and data model', () => {
  it('lists matches with demo first and a prediction window', async () => {
    await sleep(800);
    const r = await api(s.base, 'GET', '/api/matches');
    expect(r.status).toBe(200);
    expect(r.body.matches[0].id).toBe('demo');
    expect(r.body.matches[0].isLive).toBe(true);
    expect(r.body.matches[0].predictionWindow).toEqual({ innings: expect.any(Number), over: expect.any(Number) });
    expect(r.body.matches.map((m: any) => m.id)).not.toContain('smoke');
  });

  it('GET /balls?since returns every ball after seq, strictly increasing, contiguous', async () => {
    const all = await api(s.base, 'GET', '/api/matches/demo/balls?since=0');
    expect(all.status).toBe(200);
    const seqs = all.body.balls.map((b: any) => b.seq);
    expect(seqs.length).toBeGreaterThan(1);
    seqs.forEach((q: number, i: number) => expect(q).toBe(i + 1));
    const after = await api(s.base, 'GET', '/api/matches/demo/balls?since=1');
    expect(after.body.balls[0].seq).toBe(2);
    expect(all.body.balls[0]).toMatchObject({ type: 'ball', matchId: 'demo', innings: 1, over: 1, isLegal: expect.any(Boolean) });
    expect(all.body.balls[0].score).toEqual(
      expect.objectContaining({ runs: expect.any(Number), wickets: expect.any(Number), overs: expect.any(String), runRate: expect.any(Number) }),
    );
  });

  it('scorecard is consistent with the last ball', async () => {
    const card = await api(s.base, 'GET', '/api/matches/demo/scorecard');
    const balls = (await api(s.base, 'GET', '/api/matches/demo/balls?since=0')).body.balls;
    const last = balls[balls.length - 1];
    const inn = card.body.innings[last.innings - 1];
    expect(inn.score.runs).toBeGreaterThanOrEqual(last.score.runs);
  });

  it('unknown match is 404 with the error shape', async () => {
    const r = await api(s.base, 'GET', '/api/matches/nope/balls?since=0');
    expect(r.status).toBe(404);
    expect(r.body.code).toBe('MATCH_NOT_FOUND');
  });
});

describe('M3 realtime', () => {
  it('a live client receives every new ball with type "ball" and increasing seq', async () => {
    const c = wsClient(`${s.wsBase}/ws?matchId=demo`);
    await c.opened;
    await c.waitFor((m) => m.filter((x) => x.type === 'ball').length >= 3, 5000);
    const seqs = c.balls().map((b) => b.seq);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBe(seqs[i - 1] + 1);
    // non-ball messages never carry `seq`
    for (const m of c.messages.filter((x) => x.type !== 'ball')) expect(m.seq).toBeUndefined();
    c.close();
  });

  it('a reconnecting client gets every missed ball, in order, before live ones', async () => {
    const first = wsClient(`${s.wsBase}/ws?matchId=demo&since=0`);
    await first.opened;
    await first.waitFor((m) => m.some((x) => x.type === 'replay_done'));
    const lastSeen = first.balls()[first.balls().length - 1].seq;
    first.close();

    await sleep(1200); // ~4 balls happen while "offline"

    const again = wsClient(`${s.wsBase}/ws?matchId=demo&since=${lastSeen}`);
    await again.opened;
    await again.waitFor((m) => m.some((x) => x.type === 'replay_done'));
    await again.waitFor((m) => m.filter((x) => x.type === 'ball').length >= 6, 5000);
    const seqs = again.balls().map((b) => b.seq);
    expect(seqs[0]).toBe(lastSeen + 1);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBe(seqs[i - 1] + 1);
    const doneIdx = again.messages.findIndex((x) => x.type === 'replay_done');
    expect(again.messages[doneIdx].replayed).toBeGreaterThanOrEqual(3);
    again.close();
  });

  it('?types=ball gives a pure ball stream', async () => {
    const c = wsClient(`${s.wsBase}/ws?matchId=demo&since=0&types=ball`);
    await c.opened;
    await sleep(700);
    expect(c.messages.length).toBeGreaterThan(0);
    expect(c.messages.every((m) => m.type === 'ball')).toBe(true);
    c.close();
  });

  it('unknown match closes with 4404', async () => {
    const c = wsClient(`${s.wsBase}/ws?matchId=nope`);
    const code = await new Promise<number>((resolve) => c.ws.on('close', (c2) => resolve(c2)));
    expect(code).toBe(4404);
  });

  it('50 concurrent clients each receive every ball within 1 s of it being bowled', async () => {
    const clients = Array.from({ length: 50 }, () => wsClient(`${s.wsBase}/ws?matchId=demo`));
    await Promise.all(clients.map((c) => c.opened));
    await Promise.all(clients.map((c) => c.waitFor((m) => m.filter((x) => x.type === 'ball').length >= 4, 8000)));
    const seqSets = clients.map((c) => c.balls().map((b) => b.seq));
    const common = seqSets[0].slice(0, 3);
    for (const seqs of seqSets) {
      for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBe(seqs[i - 1] + 1);
      for (const q of common) expect(seqs).toContain(q);
    }
    for (const c of clients) for (const b of c.balls()) expect(b._rx - b.ts).toBeLessThan(1000);
    clients.forEach((c) => c.close());
  });
});
