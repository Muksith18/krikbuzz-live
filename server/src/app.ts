/**
 * buildApp(): wires config, DB, Redis/memory bus, the WebSocket hub, the
 * simulators and every route into one Fastify instance. Used by index.ts
 * (production) and by the tests (PGlite + MemoryBus).
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Bus } from './bus';
import type { Config } from './config';
import type { AppContext } from './context';
import { migrate, type Db } from './db';
import { TokenService } from './auth/tokens';
import { errorBody, setOriginVerify, userFromToken } from './http';
import { seedMatches, SEED_MATCHES } from './matches/repo';
import { Hub } from './realtime/hub';
import { Simulator } from './sim/simulator';
import { seedUsers } from './users/seed';
import { systemRoutes } from './routes/system';
import { authRoutes } from './routes/auth';
import { matchRoutes } from './routes/matches';
import { simulateRoutes } from './routes/simulate';
import { predictionRoutes } from './routes/predictions';
import { chatRoutes } from './routes/chat';
import { AiGateway } from './ai/gateway';
import { AskService } from './ai/ask';
import { Commentator } from './ai/commentary';
import { buildInningsSummary } from './ai/summary';
import { templateLine } from './ai/templates';
import { askRoutes } from './routes/ask';
import { botsAfterBall } from './bots';
import multipart from '@fastify/multipart';
import { pushRoutes, pushWicket } from './routes/push';
import { voiceRoutes } from './routes/voice';
import { adminRoutes } from './routes/admin';
import { leaderboard, scoreAfterBall } from './predictions/service';

export interface BuiltApp {
  app: FastifyInstance;
  ctx: AppContext;
  /** start simulators (separate so tests can drive them manually) */
  startSimulators(): void;
  shutdown(): Promise<void>;
}

export async function buildApp(config: Config, db: Db, bus: Bus, opts: { logger?: boolean } = {}): Promise<BuiltApp> {
  setOriginVerify(config.originVerify);
  await migrate(db);
  await seedMatches(db);
  await seedUsers(db, config);

  const hub = new Hub(db, bus, config.instanceId);
  await hub.init(SEED_MATCHES.map((m) => m.id));

  const app = Fastify({
    logger: opts.logger ? { level: config.env === 'production' ? 'info' : 'debug' } : false,
    bodyLimit: 16 * 1024,
    trustProxy: true,
    // Fastify answers HEAD for every GET route automatically.
    exposeHeadRoutes: true,
  });

  const log = (msg: string, extra?: Record<string, unknown>) => app.log.info(extra ?? {}, msg);
  const ai = new AiGateway(config, db, fetch, bus);
  const commentator = new Commentator(ai, bus, config.simSeedSecret);
  const sims = new Map<string, Simulator>();
  for (const m of SEED_MATCHES.filter((x) => x.simulated)) {
    const isDemo = m.id === 'demo';
    const sim = new Simulator({
      db,
      bus,
      matchId: m.id,
      instanceId: config.instanceId,
      seedSecret: config.simSeedSecret,
      intervalMs: config.simIntervalMs,
      log,
      // The hidden smoke-test match uses template commentary only (no AI quota).
      commentary: isDemo ? (b) => commentator.lineFor(b) : async (b) => ({ text: templateLine(b), ai: false }),
    });
    await sim.listenForControl();
    sims.set(m.id, sim);
  }

  const ctx: AppContext = {
    config,
    db,
    bus,
    hub,
    tokens: new TokenService(config.jwtSecret),
    sims,
    ai,
    ask: new AskService(ai),
    commentator,
    startedAt: Date.now(),
  };

  // Leader-only work after each ball (idempotent, so a failover can't double-apply it).
  for (const sim of sims.values()) {
    sim.onBall(async ({ ball, after }) => {
      // AI commentary and bots only while someone is watching: free-tier LLM quotas are
      // daily, so an empty stadium must not burn them over 40 days of uptime.
      const watched = hub.totalFans(ball.matchId) > 0;
      if (ball.matchId === 'demo' && watched) commentator.maybePreRoll(ball.matchId, after, ball.seq + 1);

      // Retention: when a new game starts, keep only the current and previous game's
      // balls. `GET /balls?since=0` then always returns everything retained, ending at
      // the live head, and replay never has a silent hole (the hub uses MIN(seq) as floor).
      if (after.startSeq === ball.seq && ball.gameNo > 2) {
        await db.query('DELETE FROM balls WHERE match_id = $1 AND game_no < $2', [ball.matchId, ball.gameNo - 1]);
      }

      // M4: score the over that just ended and push the live leaderboard.
      const result = await scoreAfterBall(db, ball, after);
      if (result) {
        await hub.broadcast(ball.matchId, { type: 'over_result', ...result });
        const { rows } = await leaderboard(db, ball.matchId, { scope: 'all', gameNo: ball.gameNo, limit: 20 });
        await hub.broadcast(ball.matchId, { type: 'leaderboard', matchId: ball.matchId, leaderboard: rows });
      }

      // Bonus: wicket push notifications (throttled, leader-only).
      if (ball.isWicket && ball.matchId === 'demo') void pushWicket(ctx, ball).catch(() => {});

      // Labelled demo bots: predict the next over, one chat line per over.
      if (watched) await botsAfterBall(ctx, ball, after);

      // G2: innings summary when an innings ends (written once per innings).
      const inn = after.innings[ball.innings - 1];
      if (inn?.complete && inn.lastSeq === ball.seq && ball.matchId === 'demo') {
        void (async () => {
          const summary = await buildInningsSummary(watched ? ai : null, after, ball.innings);
          const inserted = await db.query(
            `INSERT INTO innings_summaries (match_id, game_no, innings, headline, highlights, ai_generated, ball_seq)
             VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING innings`,
            [ball.matchId, ball.gameNo, ball.innings, summary.headline, JSON.stringify(summary.highlights), summary.aiGenerated, ball.seq],
          );
          if (inserted.length) await hub.broadcast(ball.matchId, { type: 'innings_summary', summary, ballSeq: ball.seq });
        })().catch((err) => log('innings summary failed', { error: (err as Error).message }));
      }
    });
  }

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        connectSrc: ["'self'", 'wss:', 'ws:'],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        mediaSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  });
  // Bearer-token auth (no cookies) => CORS "*" without credentials is safe.
  await app.register(cors, { origin: '*', methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] });

  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });

  app.setErrorHandler((err, req, reply) => {
    const { status, body, headers } = errorBody(err);
    if (status >= 500) req.log.error({ err }, 'unhandled error');
    for (const [k, v] of Object.entries(headers)) reply.header(k, v);
    reply.code(status).send(body);
  });

  systemRoutes(app, ctx);
  authRoutes(app, ctx);
  matchRoutes(app, ctx);
  simulateRoutes(app, ctx);
  predictionRoutes(app, ctx);
  chatRoutes(app, ctx);
  askRoutes(app, ctx);
  pushRoutes(app, ctx);
  adminRoutes(app, ctx);
  await app.register(multipart, { limits: { fileSize: 1024 * 1024, files: 1, fields: 5 } });
  voiceRoutes(app, ctx);

  // ---- static SPA (production build of /web) ----------------------------------
  const webDist = config.webDist ?? resolve(process.cwd(), 'web/dist');
  const hasWeb = existsSync(join(webDist, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      setHeaders(res, path) {
        // Hashed assets are immutable; the HTML shell and service worker must revalidate.
        if (/[/\\]assets[/\\]/.test(path)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else res.setHeader('Cache-Control', 'no-cache');
      },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0];
    if (path.startsWith('/api') || path.startsWith('/ws') || !hasWeb || (req.method !== 'GET' && req.method !== 'HEAD')) {
      return reply.code(404).send({ error: `Route ${req.method} ${path} not found`, code: 'NOT_FOUND' });
    }
    // SPA fallback: client-side routes like /match/demo serve index.html.
    reply.header('Cache-Control', 'no-cache');
    return reply.sendFile('index.html');
  });

  // ---- WebSocket: /ws?matchId=<id>&since=<seq> -----------------------------------
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4096 });
  const alive = new WeakMap<WebSocket, boolean>();
  app.server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    if (url.pathname !== '/ws' && url.pathname !== '/ws/') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // Attach the error handler synchronously, before any await, so a socket
      // error can never become an unhandled 'error' event that crashes the process.
      ws.on('error', () => ws.terminate());
      onConnection(ws, url).catch(() => ws.terminate());
    });
  });

  async function onConnection(ws: WebSocket, url: URL): Promise<void> {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    const matchId = url.searchParams.get('matchId') || url.searchParams.get('match') || 'demo';
    const sinceRaw = url.searchParams.get('since');
    const sinceNum = sinceRaw !== null && /^\d+$/.test(sinceRaw.trim()) ? Number(sinceRaw.trim()) : null;
    const token = url.searchParams.get('token') ?? url.searchParams.get('access_token');
    // A token is optional; an invalid one just means an anonymous socket.
    const user = await userFromToken(ctx, token).catch(() => null);
    ws.on('message', (data) => {
      // The only client message we understand is {type:"ping"}; everything else is ignored.
      try {
        const msg = JSON.parse(String(data)) as { type?: string };
        if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', t: Date.now() }));
      } catch {
        /* ignore */
      }
    });
    await hub.connect(ws, {
      matchId,
      since: sinceNum,
      ballsOnly: url.searchParams.get('types') === 'ball',
      userId: user?.id ?? null,
    });
  }

  // Protocol-level heartbeat: drop dead connections (no JSON heartbeats on the wire).
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, 25_000);
  heartbeat.unref();

  return {
    app,
    ctx,
    startSimulators() {
      if (!config.simEnabled) return;
      for (const s of sims.values()) s.start();
    },
    async shutdown() {
      clearInterval(heartbeat);
      for (const s of sims.values()) await s.stop();
      hub.closeAll();
      wss.close();
      await app.close();
    },
  };
}
