import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sinceSchema } from '@krikbuzz/shared';
import type { AppContext } from '../context';
import { foldGame } from '../cricket/game';
import { scorecard } from '../cricket/scorecard';
import { HttpError, parse } from '../http';
import { ballsSince, gameBalls, getMatchRow, lastBall, listMatches, toSummary, type MatchRow } from '../matches/repo';

export async function requireMatch(ctx: AppContext, id: string): Promise<MatchRow> {
  const row = await getMatchRow(ctx.db, id);
  if (!row) throw new HttpError(404, 'MATCH_NOT_FOUND', `No match with id "${id}"`);
  return row;
}

export function matchRoutes(app: FastifyInstance, ctx: AppContext): void {
  // `demo` is always first (sort_order 0), so tests using matches[0] get the live match.
  app.get('/api/matches', async () => ({ matches: await listMatches(ctx.db) }));

  app.get<{ Params: { id: string } }>('/api/matches/:id', async (req) => {
    const row = await requireMatch(ctx, req.params.id);
    return toSummary(row, await lastBall(ctx.db, row.id));
  });

  /** Every ball after `since`, in order. Paged at 5000 so a since=0 request after weeks stays bounded. */
  app.get<{ Params: { id: string } }>('/api/matches/:id/balls', async (req) => {
    const row = await requireMatch(ctx, req.params.id);
    const { since, limit } = parse(sinceSchema, req.query);
    const page = await ballsSince(ctx.db, row.id, since, limit + 1);
    const hasMore = page.length > limit;
    const balls = hasMore ? page.slice(0, limit) : page;
    return { balls, nextSince: balls.length ? balls[balls.length - 1].seq : since, hasMore };
  });

  app.get<{ Params: { id: string } }>('/api/matches/:id/scorecard', async (req) => {
    const row = await requireMatch(ctx, req.params.id);
    const { game } = parse(z.object({ game: z.coerce.number().int().min(1).optional().catch(undefined) }), req.query);
    const gameNo = game ?? row.current_game_no;
    let balls = await gameBalls(ctx.db, row.id, gameNo);
    let shownGame = gameNo;
    // Between games the new game has no balls yet: show the game that just ended.
    if (!balls.length && !game && gameNo > 1) {
      shownGame = gameNo - 1;
      balls = await gameBalls(ctx.db, row.id, shownGame);
    }
    return scorecard(foldGame(row.id, shownGame, balls));
  });
}
