/**
 * Who is at the crease and the bowler's figures, counted from the balls the page already has
 * (the feed always holds the whole current innings). Same scoring rules as the server's
 * applyBall(); tests/unit/crease.test.ts checks that both agree after every ball.
 */
import type { Ball } from '@krikbuzz/shared';

export interface CreaseFigures {
  /** the two batters at the crease; one right after a wicket, until the new batter faces a ball */
  batters: Array<{ name: string; runs: number; balls: number }>;
  bowler: { name: string; wickets: number; runs: number; overs: string };
}

/** Runs and balls faced by one batter in these balls (one innings). */
export function batterFigures(innings: Ball[], name: string): { name: string; runs: number; balls: number } {
  const own = innings.filter((b) => b.batter === name);
  return {
    name,
    runs: own.reduce((sum, b) => sum + b.batterRuns, 0),
    balls: own.filter((b) => b.extras.type !== 'wide').length, // a wide is not a ball faced
  };
}

export function creaseFigures(balls: Ball[]): CreaseFigures | null {
  const last = balls[balls.length - 1];
  if (!last) return null;
  const innings = balls.filter((b) => b.gameNo === last.gameNo && b.innings === last.innings);

  const batters = [last.batter, last.nonStriker]
    .filter((name) => name !== last.wicket?.playerOut)
    .map((name) => batterFigures(innings, name));

  const bowled = innings.filter((b) => b.bowler === last.bowler);
  const legal = bowled.filter((b) => b.isLegal).length;
  return {
    batters,
    bowler: {
      name: last.bowler,
      wickets: bowled.filter((b) => b.wicket && b.wicket.kind !== 'run out').length,
      // byes and leg-byes are not charged to the bowler
      runs: bowled.reduce((sum, b) => sum + (b.extras.type === 'bye' || b.extras.type === 'legbye' ? 0 : b.runs), 0),
      overs: `${Math.floor(legal / 6)}.${legal % 6}`,
    },
  };
}
