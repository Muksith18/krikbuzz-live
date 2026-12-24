/**
 * Key stats, over cards, highlights and graphs, all counted from the balls the page already
 * has (no extra requests, no AI). tests/unit/match-stats.test.ts checks them against the
 * server's scorecard after every ball.
 */
import type { Ball } from '@krikbuzz/shared';
import { batterFigures } from './crease';

const sameInnings = (a: Ball, b: Ball) => a.gameNo === b.gameNo && a.innings === b.innings;

export interface KeyStats {
  partnership: { runs: number; balls: number };
  lastWicket: { name: string; how: string; runs: number; balls: number; score: string; overs: string } | null;
  /** runs and wickets in the last 30 legal balls; null until 5 overs have been bowled */
  lastFive: { runs: number; wickets: number } | null;
}

export function keyStats(balls: Ball[]): KeyStats | null {
  const last = balls[balls.length - 1];
  if (!last) return null;
  const innings = balls.filter((b) => sameInnings(b, last));

  const wicketBall = innings.filter((b) => b.isWicket).at(-1);
  const since = wicketBall ? innings.filter((b) => b.seq > wicketBall.seq) : innings;

  // Score now, minus the score when 5 overs fewer had been bowled.
  const start = last.score.legalBalls - 30;
  const then = innings.find((b) => b.isLegal && b.score.legalBalls === start)?.score ?? { runs: 0, wickets: 0 };

  return {
    partnership: { runs: since.reduce((sum, b) => sum + b.runs, 0), balls: since.filter((b) => b.isLegal).length },
    lastWicket: wicketBall?.wicket
      ? {
          ...batterFigures(innings, wicketBall.wicket.playerOut),
          how: wicketBall.wicket.kind === 'run out' ? 'run out' : `${wicketBall.wicket.kind}, ${wicketBall.bowler}`,
          score: `${wicketBall.score.runs}/${wicketBall.score.wickets}`,
          overs: wicketBall.score.overs,
        }
      : null,
    lastFive: start < 0 ? null : { runs: last.score.runs - then.runs, wickets: last.score.wickets - then.wickets },
  };
}

export interface OverStat {
  over: number;
  runs: number;
  wickets: number;
  /** team score at the end of the over (or now, for the over in progress) */
  total: number;
}

export function oversOf(balls: Ball[], gameNo: number, innings: number): OverStat[] {
  const overs: OverStat[] = [];
  for (const b of balls) {
    if (b.gameNo !== gameNo || b.innings !== innings) continue;
    let o = overs[overs.length - 1];
    if (!o || o.over !== b.over) {
      o = { over: b.over, runs: 0, wickets: 0, total: 0 };
      overs.push(o);
    }
    o.runs += b.runs;
    if (b.isWicket) o.wickets += 1;
    o.total = b.score.runs;
  }
  return overs;
}

/** Did this ball end its over? Also true when the innings ended part-way through the over. */
export function endsOver(ball: Ball, next: Ball | undefined): boolean {
  return (ball.isLegal && ball.ball === 6) || (!!next && !sameInnings(ball, next));
}

export type FeedFilter = 'all' | 'wickets' | 'boundaries';

/** The current game's wickets, or its fours and sixes. */
export function highlights(balls: Ball[], filter: Exclude<FeedFilter, 'all'>): Ball[] {
  const gameNo = balls[balls.length - 1]?.gameNo;
  return balls.filter((b) => b.gameNo === gameNo && (filter === 'wickets' ? b.isWicket : b.batterRuns === 4 || b.batterRuns === 6));
}
