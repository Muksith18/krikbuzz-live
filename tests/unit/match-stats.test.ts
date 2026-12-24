/** Key stats, over cards and graphs are counted in the browser from the feed: they must equal the server's scorecard. */
import { describe, expect, it } from 'vitest';
import type { Ball } from '@krikbuzz/shared';
import { newGame, nextBall, type GameState } from '../../server/src/cricket/game';
import { createRng } from '../../server/src/sim/rng';
import { endsOver, highlights, keyStats, oversOf } from '../../web/src/lib/matchStats';

/** Play whole games, calling `check` after every ball. */
function eachBall(seed: string, check: (balls: Ball[], game: GameState) => void): { balls: Ball[]; game: GameState } {
  let game = newGame('demo', 1);
  const balls: Ball[] = [];
  for (let seq = 1; !game.complete; seq++) {
    const r = nextBall(game, createRng(seed, 'demo', 1, seq), { matchId: 'demo', seq, ts: 0 });
    balls.push(r.ball);
    game = r.next;
    check(balls, game);
  }
  return { balls, game };
}

describe('keyStats', () => {
  it('partnership, last wicket and last 5 overs match the server after every ball', () => {
    for (const seed of ['ks-1', 'ks-2', 'ks-3']) {
      const byLegal = new Map<string, { runs: number; wickets: number }>();
      eachBall(seed, (balls, game) => {
        const b = balls[balls.length - 1];
        const inn = game.innings[b.innings - 1];
        const k = keyStats(balls)!;
        // The 10th wicket opens no new partnership on the server; the page shows 0 (0) until the next innings.
        if (inn.wickets < 10) {
          const p = inn.partnerships[inn.partnerships.length - 1];
          expect(k.partnership).toEqual({ runs: p.runs, balls: p.balls });
        }
        const f = inn.fallOfWickets[inn.fallOfWickets.length - 1];
        if (!f) expect(k.lastWicket).toBeNull();
        else {
          const out = inn.batters.find((x) => x.name === f.playerOut)!;
          expect(k.lastWicket).toMatchObject({ name: f.playerOut, runs: out.runs, balls: out.balls, score: `${f.runs}/${f.wicket}`, overs: f.overs });
        }
        if (b.isLegal) byLegal.set(`${b.innings}-${inn.legalBalls}`, { runs: inn.runs, wickets: inn.wickets });
        if (inn.legalBalls < 30) expect(k.lastFive).toBeNull();
        else {
          const then = byLegal.get(`${b.innings}-${inn.legalBalls - 30}`) ?? { runs: 0, wickets: 0 };
          expect(k.lastFive).toEqual({ runs: inn.runs - then.runs, wickets: inn.wickets - then.wickets });
        }
      });
    }
  });
  it('is empty before the first ball', () => expect(keyStats([])).toBeNull());
});

describe('oversOf (graphs)', () => {
  it('gives runs, wickets and the running total of every over', () => {
    const { balls, game } = eachBall('ks-1', () => {});
    for (const n of [1, 2] as const) {
      const inn = game.innings[n - 1];
      const overs = oversOf(balls, 1, n);
      expect(overs.map((o) => o.runs)).toEqual(inn.overRuns.map((r) => r ?? 0));
      expect(overs.reduce((s, o) => s + o.wickets, 0)).toBe(inn.wickets);
      expect(overs[overs.length - 1].total).toBe(inn.runs);
    }
    expect(oversOf(balls, 2, 1)).toEqual([]);
  });
});

describe('feed helpers', () => {
  const { balls } = eachBall('ks-2', () => {});
  it('one card per over, including an innings that ends part-way through an over', () => {
    const ends = balls.filter((b, i) => endsOver(b, balls[i + 1])).length;
    expect(ends).toBeGreaterThanOrEqual(new Set(balls.slice(0, -1).map((b) => `${b.innings}-${b.over}`)).size - 1);
    const lastOfFirst = balls.filter((b) => b.innings === 1).at(-1)!;
    expect(endsOver(lastOfFirst, balls.find((b) => b.innings === 2))).toBe(true);
    const wide = balls.find((b) => b.extras.type === 'wide' && b.ball !== 6)!;
    expect(endsOver(wide, balls[balls.indexOf(wide) + 1])).toBe(false);
  });
  it('filters wickets and boundaries', () => {
    expect(highlights(balls, 'wickets')).toEqual(balls.filter((b) => b.isWicket));
    expect(highlights(balls, 'boundaries').every((b) => b.batterRuns === 4 || b.batterRuns === 6)).toBe(true);
    expect(highlights([...balls, { ...balls[0], gameNo: 2 }], 'wickets')).toEqual([]); // current game only
  });
});
