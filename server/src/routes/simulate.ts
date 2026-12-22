/**
 * POST /api/matches/:id/simulate: admin only (401 without a token, 403 for fans).
 *
 * Accepts ANY body. Supported actions:
 *   start | resume                   resume the simulator
 *   pause | stop      {durationMs}   pause (demo auto-resumes after at most 30 s)
 *   step | next | ball {count|balls}  bowl n balls now (max 10)
 *   speed            {intervalMs}    change cadence (clamped to 500..2200 ms)
 *   reset                            abandon the current game, start a new one
 *   inject           {outcome}       bowl one ball with a forced outcome
 *                                    (wicket | four | six | wide | noball)
 * Empty body / unknown action => bowl one ball now.
 *
 * Guard rails so the PUBLIC admin test login can't break the always-live demo:
 * forced balls <= 10/min, reset <= 1 per 10 min, pauses auto-resume.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import type { ForcedOutcome } from '../cricket/game';
import { HttpError, rateLimit, requireAdmin } from '../http';
import type { SimControl } from '../sim/simulator';
import { requireMatch } from './matches';

const OUTCOMES: ForcedOutcome[] = ['wicket', 'four', 'six', 'wide', 'noball'];

const bodySchema = z
  .object({
    action: z.string().trim().toLowerCase().optional().catch(undefined),
    count: z.coerce.number().int().min(1).max(10).optional().catch(undefined),
    balls: z.coerce.number().int().min(1).max(10).optional().catch(undefined),
    durationMs: z.coerce.number().int().min(1000).optional().catch(undefined),
    intervalMs: z.coerce.number().int().optional().catch(undefined),
    outcome: z.string().trim().toLowerCase().optional().catch(undefined),
    event: z.string().trim().toLowerCase().optional().catch(undefined),
  })
  .catch({});

export function simulateRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post<{ Params: { id: string } }>('/api/matches/:id/simulate', async (req) => {
    const admin = await requireAdmin(ctx, req);
    const row = await requireMatch(ctx, req.params.id);
    if (!row.simulated) throw new HttpError(409, 'NOT_SIMULATED', 'This match has no simulator');
    const body = bodySchema.parse(req.body ?? {});
    const isDemo = row.id === 'demo';
    const action = body.action ?? 'step';

    // The admin test login is public, so on the always-live `demo` match the actions that
    // could stop the feed (pause/stop) or wipe in-flight predictions (reset) are accepted
    // but not applied. They work on the hidden `smoke` match. Speed changes auto-revert.
    if (isDemo && ['pause', 'stop', 'reset'].includes(action)) {
      await ctx.db.query('INSERT INTO audit_log (user_id, action, detail) VALUES ($1, $2, $3)', [admin.id, `simulate:${action}:ignored`, JSON.stringify({ matchId: row.id })]);
      return { ok: true, matchId: row.id, action, applied: false, note: `"${action}" is disabled on the always-live demo match; try it on "smoke"` };
    }

    let cmd: SimControl;
    if (action === 'start' || action === 'resume') {
      cmd = { action: 'resume' };
    } else if (action === 'pause' || action === 'stop') {
      // Pauses can't be chained to freeze the demo: at most 3 per 10 minutes.
      if (isDemo) await rateLimit(ctx, `sim-pause:${row.id}`, 3, 10 * 60_000, 'The demo can be paused 3 times per 10 minutes');
      const max = isDemo ? 30_000 : 10 * 60_000;
      cmd = { action: 'pause', pauseMs: Math.min(body.durationMs ?? max, max) };
    } else if (action === 'speed') {
      cmd = { action: 'speed', intervalMs: Math.min(2200, Math.max(500, body.intervalMs ?? 2200)), revertAfterMs: isDemo ? 60_000 : undefined };
    } else if (action === 'reset') {
      if (isDemo) await rateLimit(ctx, `sim-reset:${row.id}`, 1, 10 * 60_000, 'The demo can be reset once every 10 minutes');
      cmd = { action: 'reset' };
    } else if (action === 'inject') {
      const outcome = (body.outcome ?? body.event ?? 'wicket') as ForcedOutcome;
      if (!OUTCOMES.includes(outcome)) {
        throw new HttpError(400, 'VALIDATION_ERROR', `outcome must be one of ${OUTCOMES.join(', ')}`);
      }
      if (isDemo) await rateLimit(ctx, `sim-force:${row.id}`, 10, 60_000, 'At most 10 forced balls per minute on the demo');
      cmd = { action: 'step', count: 1, force: outcome };
    } else {
      // step | next | ball | anything unknown => bowl now
      const count = body.count ?? body.balls ?? 1;
      if (isDemo) {
        for (let i = 0; i < count; i++) {
          await rateLimit(ctx, `sim-force:${row.id}`, 10, 60_000, 'At most 10 forced balls per minute on the demo');
        }
      }
      cmd = { action: 'step', count };
    }

    await ctx.bus.publish(`sim:control:${row.id}`, JSON.stringify(cmd));
    await ctx.db.query('INSERT INTO audit_log (user_id, action, detail) VALUES ($1, $2, $3)', [
      admin.id,
      `simulate:${cmd.action}`,
      JSON.stringify({ matchId: row.id, ...cmd }),
    ]);
    const local = ctx.sims.get(row.id);
    return { ok: true, matchId: row.id, action: cmd.action, command: cmd, simulator: local?.status() ?? null };
  });
}
