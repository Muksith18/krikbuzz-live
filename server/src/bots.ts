/**
 * Clearly-labelled demo bots (users.is_bot = true, shown with a "bot" badge) so a
 * judge opening the app never sees an empty leaderboard or a silent chat.
 * Leader-only, at most one chat line per over, pre-written lines (no AI quota).
 */
import type { Ball } from '@krikbuzz/shared';
import { BUCKETS } from '@krikbuzz/shared';
import type { AppContext } from './context';
import type { GameState } from './cricket/game';
import { pointerAfter } from './cricket/game';
import { placePrediction } from './predictions/service';
import { publishChat } from './routes/chat';

const LINES = {
  wicket: ['Big wicket! Game on now.', 'That changes everything.', 'Huge moment in this match.'],
  six: ['What a strike! Into the stands.', 'That is a monster hit.', 'Clean hitting, love it.'],
  four: ['Lovely timing on that one.', 'Pure placement, four runs.', 'The fielders had no chance.'],
  over: ['Tidy over that.', 'Pressure building now.', 'Next over could decide it.', 'Fielding side looking sharp.', 'Run rate creeping up.'],
};

export async function botsAfterBall(ctx: AppContext, ball: Ball, after: GameState): Promise<void> {
  if (!ctx.config.botsEnabled || ball.matchId !== 'demo') return;
  const inn = after.innings[ball.innings - 1];
  const overEnded = (ball.isLegal && inn.legalInOver === 0) || inn.complete;
  if (!overEnded) return;

  const bots = await ctx.db.query<{ id: string; name: string }>('SELECT id, name FROM users WHERE is_bot = TRUE ORDER BY name');
  if (!bots.length) return;

  // Each bot predicts the next over (skipping silently if it's locked or already picked).
  const ptr = pointerAfter(after);
  if (!after.complete && ptr.over <= 20) {
    for (const [i, bot] of bots.entries()) {
      const bucket = BUCKETS[(ball.seq + i * 7) % BUCKETS.length];
      await placePrediction(ctx.db, 'demo', bot.id, { innings: ptr.innings, over: ptr.over, bucket }).catch(() => {});
    }
  }

  // One bot says one line about the over that just ended.
  const overBalls = inn.overRuns[ball.over - 1] ?? 0;
  const pool = ball.isWicket ? LINES.wicket : ball.batterRuns === 6 ? LINES.six : ball.batterRuns === 4 ? LINES.four : LINES.over;
  const bot = bots[ball.seq % bots.length];
  const text = `${pool[ball.seq % pool.length]} (${overBalls} off the over)`;
  await publishChat(ctx, 'demo', { id: bot.id, name: bot.name, isBot: true }, text).catch(() => {});
}
