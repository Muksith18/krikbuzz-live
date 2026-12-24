import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { askSchema, type InningsSummary } from '@krikbuzz/shared';
import type { AppContext } from '../context';
import { foldGame } from '../cricket/game';
import { clientNetwork, parse, rateLimit } from '../http';
import { gameBalls } from '../matches/repo';
import { requireMatch } from './matches';

export function askRoutes(app: FastifyInstance, ctx: AppContext): void {
  /** Ask the match. Works without an account; the LLM budget (not a 429) limits AI use. */
  app.post<{ Params: { id: string } }>('/api/matches/:id/ask', async (req) => {
    await rateLimit(ctx, `ask:${clientNetwork(req)}`, 120, 60_000, 'Too many questions; wait a minute');
    const row = await requireMatch(ctx, req.params.id);
    const { question } = parse(askSchema, req.body);
    let balls = await gameBalls(ctx.db, row.id, row.current_game_no);
    let gameNo = row.current_game_no;
    // Between games: answer about the game that just finished.
    if (!balls.length && gameNo > 1) {
      gameNo -= 1;
      balls = await gameBalls(ctx.db, row.id, gameNo);
    }
    const game = balls.length ? foldGame(row.id, gameNo, balls) : null;
    // Per-network LLM allowance (well below the shared budget). Past it, answers are
    // the deterministic templates: still correct, never a 429.
    const llm = await ctx.bus.rateReserve(`rl:ask-llm:${clientNetwork(req)}`, randomUUID(), 5, 60_000);
    return ctx.ask.answer(question, game, balls.length ? balls[balls.length - 1].seq : row.last_seq, llm.ok && row.id !== 'smoke'); // the smoke-test match never uses AI quota
  });

  app.get<{ Params: { id: string } }>('/api/matches/:id/summaries', async (req) => {
    const row = await requireMatch(ctx, req.params.id);
    const rows = await ctx.db.query<{ game_no: number; innings: number; headline: string; highlights: string[]; ai_generated: boolean }>(
      'SELECT game_no, innings, headline, highlights, ai_generated FROM innings_summaries WHERE match_id = $1 ORDER BY game_no DESC, innings DESC LIMIT 10',
      [row.id],
    );
    const summaries: InningsSummary[] = rows.map((r) => ({
      matchId: row.id,
      gameNo: r.game_no,
      innings: r.innings as 1 | 2,
      headline: r.headline,
      highlights: r.highlights,
      aiGenerated: r.ai_generated,
    }));
    return { summaries };
  });
}
