import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { predictionSchema } from '@krikbuzz/shared';
import type { AppContext } from '../context';
import { optionalUser, parse, requireUser } from '../http';
import { leaderboard, myPredictions, placePrediction } from '../predictions/service';
import { requireMatch } from './matches';

const lbQuery = z.object({
  scope: z.enum(['all', 'game']).catch('all').default('all'),
  limit: z.coerce.number().int().min(1).max(1000).catch(100).default(100),
});

export function predictionRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post<{ Params: { id: string } }>('/api/matches/:id/predictions', async (req, reply) => {
    const user = await requireUser(ctx, req);
    const pick = parse(predictionSchema, req.body);
    const prediction = await placePrediction(ctx.db, req.params.id, user.id, pick);
    return reply.code(201).send({ prediction });
  });

  app.get<{ Params: { id: string } }>('/api/matches/:id/predictions/me', async (req) => {
    const user = await requireUser(ctx, req);
    const row = await requireMatch(ctx, req.params.id);
    return { gameNo: row.current_game_no, predictions: await myPredictions(ctx.db, row.id, user.id, row.current_game_no) };
  });

  app.get<{ Params: { id: string } }>('/api/matches/:id/leaderboard', async (req) => {
    const row = await requireMatch(ctx, req.params.id);
    const q = parse(lbQuery, req.query);
    const user = await optionalUser(ctx, req);
    const { rows, me } = await leaderboard(ctx.db, row.id, { scope: q.scope, gameNo: row.current_game_no, limit: q.limit, userId: user?.id });
    return { leaderboard: rows, me, scope: q.scope, gameNo: row.current_game_no };
  });
}
