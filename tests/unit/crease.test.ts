/** The scorebug's batter/bowler figures are counted in the browser from the feed: they must equal the server's scorecard. */
import { describe, expect, it } from 'vitest';
import { newGame, nextBall } from '../../server/src/cricket/game';
import { createRng } from '../../server/src/sim/rng';
import type { Ball } from '@krikbuzz/shared';
import { creaseFigures } from '../../web/src/lib/crease';

describe('creaseFigures', () => {
  it('matches the folded scorecard after every ball of a whole game', () => {
    let game = newGame('demo', 1);
    const balls: Ball[] = [];
    for (let seq = 1; !game.complete; seq++) {
      const r = nextBall(game, createRng('crease', 'demo', 1, seq), { matchId: 'demo', seq, ts: 0 });
      balls.push(r.ball);
      game = r.next;
      const inn = game.innings[r.ball.innings - 1];
      const f = creaseFigures(balls)!;
      const bowler = inn.bowlers.find((b) => b.name === r.ball.bowler)!;
      expect(f.bowler).toEqual({ name: bowler.name, wickets: bowler.wickets, runs: bowler.runs, overs: `${Math.floor(bowler.legalBalls / 6)}.${bowler.legalBalls % 6}` });
      for (const b of f.batters) {
        const s = inn.batters.find((x) => x.name === b.name)!;
        expect(b).toEqual({ name: s.name, runs: s.runs, balls: s.balls });
        expect(s.out).toBeNull();
      }
      expect(f.batters.length).toBe(r.ball.isWicket ? 1 : 2);
    }
  });
  it('is empty before the first ball', () => expect(creaseFigures([])).toBeNull());
});
