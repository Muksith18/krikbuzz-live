/** M4 predictions + leaderboard and M5 fan chat, end to end. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, sleep, startTestServer, wsClient, type TestServer } from '../helpers';

let s: TestServer;

async function newFan(tag: string): Promise<{ token: string; id: string }> {
  const r = await api(s.base, 'POST', '/api/auth/signup', {
    email: `${tag}-${Math.random().toString(36).slice(2)}@example.com`,
    password: 'password123',
    name: tag,
  });
  return { token: r.body.token, id: r.body.user.id };
}

async function window(): Promise<{ innings: number; over: number }> {
  for (let i = 0; i < 50; i++) {
    const m = (await api(s.base, 'GET', '/api/matches/demo')).body;
    if (m.predictionWindow) return m.predictionWindow;
    await sleep(100);
  }
  throw new Error('no prediction window');
}

beforeAll(async () => {
  s = await startTestServer();
  s.built.startSimulators();
  await sleep(700);
});

afterAll(async () => {
  await s?.close();
});

describe('M4 predictions', () => {
  it('accepts a pick for the open over (201), rejects a duplicate (409) and needs a token (401)', async () => {
    const fan = await newFan('predictor');
    const w = await window();
    const nextOpen = { innings: w.innings, over: Math.min(20, w.over + 1) }; // one over ahead, so it can't lock mid-test
    const ok = await api(s.base, 'POST', '/api/matches/demo/predictions', { ...nextOpen, bucket: '6-10' }, fan.token);
    expect(ok.status).toBe(201);
    expect(ok.body.prediction).toMatchObject({ ...nextOpen, bucket: '6-10', gameNo: expect.any(Number) });
    const dup = await api(s.base, 'POST', '/api/matches/demo/predictions', { ...nextOpen, bucket: '0-5' }, fan.token);
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('ALREADY_PREDICTED');
    expect((await api(s.base, 'POST', '/api/matches/demo/predictions', { ...nextOpen, bucket: '0-5' })).status).toBe(401);
  });

  it('is lenient on input ("2", "6 – 10") and strict on invalid buckets (400)', async () => {
    const fan = await newFan('lenient');
    const w = await window();
    const ok = await api(s.base, 'POST', '/api/matches/demo/predictions', { innings: String(w.innings), over: String(Math.min(20, w.over + 2)), bucket: ' 6 – 10 ' }, fan.token);
    expect(ok.status).toBe(201);
    const bad = await api(s.base, 'POST', '/api/matches/demo/predictions', { innings: 1, over: 5, bucket: 'lots' }, fan.token);
    expect(bad.status).toBe(400);
  });

  it('locks an over once it has started (409 PREDICTION_LOCKED)', async () => {
    const fan = await newFan('late');
    const m = (await api(s.base, 'GET', '/api/matches/demo')).body;
    // the current over has started (a ball was bowled in it), or it is in the past
    const r = await api(s.base, 'POST', '/api/matches/demo/predictions', { innings: m.currentInnings, over: Math.max(1, m.currentOver - 1), bucket: '0-5' }, fan.token);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('PREDICTION_LOCKED');
  });

  it('allows exactly one of many simultaneous identical picks', async () => {
    const fan = await newFan('racer');
    const w = await window();
    const body = { innings: w.innings, over: Math.min(20, w.over + 3), bucket: '11+' };
    const results = await Promise.all(Array.from({ length: 6 }, () => api(s.base, 'POST', '/api/matches/demo/predictions', body, fan.token)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
  });

  it('scores the over after it ends (10 / 3 / 0) and shows the fan on the live leaderboard with `me`', async () => {
    const fan = await newFan('scorer');
    const w = await window();
    await api(s.base, 'POST', '/api/matches/demo/predictions', { ...w, bucket: '0-5' }, fan.token);
    let me: any = null;
    for (let i = 0; i < 100 && !(me && me.predictions === 1 && (await scored())); i++) {
      await sleep(200);
      me = (await api(s.base, 'GET', '/api/matches/demo/leaderboard', undefined, fan.token)).body.me;
    }
    async function scored() {
      const mine = (await api(s.base, 'GET', '/api/matches/demo/predictions/me', undefined, fan.token)).body.predictions;
      return mine.some((p: any) => p.status !== 'pending');
    }
    const mine = (await api(s.base, 'GET', '/api/matches/demo/predictions/me', undefined, fan.token)).body.predictions;
    const p = mine[0];
    expect(['scored', 'void']).toContain(p.status);
    if (p.status === 'scored') {
      const actual = p.actual.bucket;
      const expected = actual === '0-5' ? 10 : actual === '6-10' ? 3 : 0;
      expect(p.points).toBe(expected);
    }
    const lb = (await api(s.base, 'GET', '/api/matches/demo/leaderboard', undefined, fan.token)).body;
    expect(lb.scope).toBe('all');
    expect(lb.leaderboard.find((r: any) => r.userId === fan.id)).toBeTruthy();
    expect(lb.me.userId).toBe(fan.id);
    expect(JSON.stringify(lb)).not.toContain('@'); // never leaks emails
  });
});

describe('M5 fan chat', () => {
  it('broadcasts a message to WebSocket fans in realtime (201)', async () => {
    const fan = await newFan('chatty');
    const c = wsClient(`${s.wsBase}/ws?matchId=demo`);
    await c.opened;
    const r = await api(s.base, 'POST', '/api/matches/demo/chat', { text: 'What a match! He killed it with that six' }, fan.token);
    expect(r.status).toBe(201);
    expect(r.body.message).toMatchObject({ text: 'What a match! He killed it with that six', user: { name: 'chatty', isBot: false } });
    await c.waitFor((m) => m.some((x) => x.type === 'chat' && x.message.id === r.body.message.id), 3000);
    const chatMsg = c.messages.find((x) => x.type === 'chat');
    expect(chatMsg.seq).toBeUndefined();
    c.close();
    const hist = await api(s.base, 'GET', '/api/matches/demo/chat');
    expect(hist.body.messages.some((m: any) => m.id === r.body.message.id)).toBe(true);
  });

  it('rate limits at 5 messages per 10 seconds (6th => 429 with Retry-After)', async () => {
    const fan = await newFan('spammer');
    const codes: number[] = [];
    let retryAfter: string | null = null;
    for (let i = 0; i < 6; i++) {
      const r = await api(s.base, 'POST', '/api/matches/demo/chat', { text: `msg ${i}` }, fan.token);
      codes.push(r.status);
      if (r.status === 429) retryAfter = r.headers.get('retry-after');
    }
    expect(codes).toEqual([201, 201, 201, 201, 201, 429]);
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });

  it('blocks abuse with 422 (incl. leetspeak and Hinglish) and allows cricket slang', async () => {
    const fan = await newFan('moderated');
    for (const text of ['you are a stupid idiot', 'what an 1d10t', 'chutiya umpire', 'I will kill you']) {
      const r = await api(s.base, 'POST', '/api/matches/demo/chat', { text }, fan.token);
      expect(r.status, text).toBe(422);
      expect(r.body.code).toBe('MESSAGE_BLOCKED');
    }
    const ok = await api(s.base, 'POST', '/api/matches/demo/chat', { text: 'kya chakka! murdered that six' }, fan.token);
    expect(ok.status).toBe(201);
  });

  it('blocked messages do not use up the rate-limit budget', async () => {
    const fan = await newFan('blockedfirst');
    for (let i = 0; i < 5; i++) await api(s.base, 'POST', '/api/matches/demo/chat', { text: 'idiot' }, fan.token);
    const r = await api(s.base, 'POST', '/api/matches/demo/chat', { text: 'fair enough, good over' }, fan.token);
    expect(r.status).toBe(201);
  });

  it('abuse is always 422: when repeated, and right after a burst that hit the rate limit', async () => {
    const abuser = await newFan('repeatabuser');
    const say = async (text: string, token: string) => (await api(s.base, 'POST', '/api/matches/demo/chat', { text }, token)).status;
    for (let i = 0; i < 10; i++) expect(await say('you are a stupid idiot', abuser.token), `abuse #${i + 1}`).toBe(422);
    const burst = await newFan('burstfan');
    for (let i = 0; i < 12; i++) await say(`hello ${i}`, burst.token);
    expect(await say('you are a stupid idiot', burst.token)).toBe(422);
  });

  it('someone who keeps being abusive is muted (403 for clean messages)', async () => {
    const fan = await newFan('muted');
    for (let i = 0; i < 16; i++) await api(s.base, 'POST', '/api/matches/demo/chat', { text: 'idiot' }, fan.token);
    const r = await api(s.base, 'POST', '/api/matches/demo/chat', { text: 'good over' }, fan.token);
    expect(r).toMatchObject({ status: 403, body: { code: 'MUTED' } });
  });

  it('without the AI moderator, adverts and links are blocked by the local filter', async () => {
    const fan = await newFan('advertiser');
    for (const text of ['join telegram for free tips', 'visit cheapbets.com now']) {
      expect((await api(s.base, 'POST', '/api/matches/demo/chat', { text }, fan.token)).status, text).toBe(422);
    }
  });

  it('a flood of abuse from one account is cut off with 429', async () => {
    const fan = await newFan('flooder');
    const codes: number[] = [];
    for (let i = 0; i < 65; i++) codes.push((await api(s.base, 'POST', '/api/matches/demo/chat', { text: 'idiot' }, fan.token)).status);
    expect(codes.slice(0, 60).every((c) => c === 422)).toBe(true);
    expect(codes.slice(60).every((c) => c === 429)).toBe(true);
  });

  it('40 fans on one network can all chat in the same minute', async () => {
    const fans = await Promise.all(Array.from({ length: 40 }, (_, i) => newFan(`crowd${i}`)));
    const codes = await Promise.all(fans.map((f) => api(s.base, 'POST', '/api/matches/demo/chat', { text: 'come on!' }, f.token).then((r) => r.status)));
    expect(codes.every((c) => c === 201), codes.join(' ')).toBe(true);
  });

  it('needs auth to post (401) and validates the body (400)', async () => {
    expect((await api(s.base, 'POST', '/api/matches/demo/chat', { text: 'hi' })).status).toBe(401);
    const fan = await newFan('empty');
    expect((await api(s.base, 'POST', '/api/matches/demo/chat', { text: '   ' }, fan.token)).status).toBe(400);
  });
});
