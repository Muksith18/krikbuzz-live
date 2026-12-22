import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { pushStats } from './push';

const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();
// Sample the event-loop lag on a timer; requests only read the last value
// (so a flood of /api/ready calls cannot manipulate the readiness state).
let lastLagMs = 0;
setInterval(() => {
  lastLagMs = Number.isFinite(loop.mean) ? loop.mean / 1e6 : 0;
  loop.reset();
}, 1000).unref();

export function systemRoutes(app: FastifyInstance, ctx: AppContext): void {
  // Contract: exactly {"status":"ok"}. Nothing else, ever.
  app.get('/api/health', async () => ({ status: 'ok' }));

  // Server clock, so load tests can correct for client clock skew when measuring latency.
  app.get('/api/time', async () => ({ now: Date.now() }));

  // Readiness for the load balancer: process responsive + DB reachable.
  // Redis being down is a DEGRADED state (reported on /api/status), not unready,
  // so a Redis blip never takes the whole site offline.
  app.get('/api/ready', async (_req, reply) => {
    const lagMs = lastLagMs;
    const dbOk = await ctx.db.ping();
    const ready = dbOk && lagMs < 200;
    return reply.code(ready ? 200 : 503).send({ ready, db: dbOk, eventLoopLagMs: Math.round(lagMs) });
  });

  app.get('/api/status', async () => ({
    status: 'ok',
    instance: ctx.config.instanceId,
    uptimeSec: Math.round((Date.now() - ctx.startedAt) / 1000),
    redis: { kind: ctx.bus.kind, healthy: ctx.bus.healthy() },
    db: { kind: ctx.db.kind },
    connections: ctx.hub.connections(),
    fansByMatch: { demo: ctx.hub.totalFans('demo') },
    instances: ctx.hub.instancesSeen(),
    hub: ctx.hub.stats,
    simulators: [...ctx.sims.values()].map((s) => s.status()),
    ai: { ...ctx.ai.status(), commentary: ctx.commentator.stats, ask: ctx.ask.stats },
    push: pushStats,
    memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
  }));
}
