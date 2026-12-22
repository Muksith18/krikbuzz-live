import { describe, expect, it } from 'vitest';
import type { Ball } from '@krikbuzz/shared';
import { applyBall, foldGame, newGame, nextBall, pointerAfter, type GameState } from '../../server/src/cricket/game';
import { TEAMS, ROSTER_NAMES } from '../../server/src/cricket/players';
import { createRng } from '../../server/src/sim/rng';

/** Simulate one complete game the way the simulator does. */
function playGame(secret: string, gameNo = 1, startSeq = 1): { balls: Ball[]; game: GameState } {
  let game = newGame('demo', gameNo);
  const balls: Ball[] = [];
  let seq = startSeq;
  while (!game.complete) {
    const { ball, next } = nextBall(game, createRng(secret, 'demo', gameNo, seq), { matchId: 'demo', seq, ts: seq * 1000 });
    balls.push(ball);
    game = next;
    seq += 1;
    if (balls.length > 400) throw new Error('game did not terminate');
  }
  return { balls, game };
}

describe('players', () => {
  it('every player name is unique across all teams', () => {
    const names = TEAMS.flatMap((t) => t.players.map((p) => p.name));
    expect(new Set(names).size).toBe(names.length);
    expect(ROSTER_NAMES.length).toBeGreaterThan(names.length);
  });
});

describe('cricket engine: scoring invariants (property test over 40 seeded games)', () => {
  const games = Array.from({ length: 40 }, (_, i) => playGame(`seed-${i}`, (i % 7) + 1));

  it('sum of ball runs equals the team score, every innings', () => {
    for (const { balls, game } of games) {
      for (const inn of game.innings) {
        const own = balls.filter((b) => b.innings === inn.innings);
        expect(own.reduce((s, b) => s + b.runs, 0)).toBe(inn.runs);
        expect(own[own.length - 1].score.runs).toBe(inn.runs);
      }
    }
  });

  it('overs count legal balls only, and never exceed 20', () => {
    for (const { balls, game } of games) {
      for (const inn of game.innings) {
        const own = balls.filter((b) => b.innings === inn.innings);
        const legal = own.filter((b) => b.isLegal).length;
        expect(legal).toBe(inn.legalBalls);
        expect(legal).toBeLessThanOrEqual(120);
        expect(own[own.length - 1].score.legalBalls).toBe(legal);
        expect(own[own.length - 1].score.overs).toBe(`${Math.floor(legal / 6)}.${legal % 6}`);
        // wides and no-balls are never legal
        for (const b of own) expect(b.isLegal).toBe(b.extras.type !== 'wide' && b.extras.type !== 'noball');
      }
    }
  });

  it('runs = batter runs + extras on every ball; wickets <= 10', () => {
    for (const { balls, game } of games) {
      for (const b of balls) expect(b.runs).toBe(b.batterRuns + b.extras.runs);
      for (const inn of game.innings) expect(inn.wickets).toBeLessThanOrEqual(10);
    }
  });

  it('batting card runs + extras = total; bowler wickets + run-outs = wickets', () => {
    for (const { game } of games) {
      for (const inn of game.innings) {
        const bat = inn.batters.reduce((s, b) => s + b.runs, 0);
        const extras = inn.extras.wide + inn.extras.noball + inn.extras.bye + inn.extras.legbye;
        expect(bat + extras).toBe(inn.runs);
        const runOuts = inn.batters.filter((b) => b.out?.kind === 'run out').length;
        expect(inn.bowlers.reduce((s, b) => s + b.wickets, 0) + runOuts).toBe(inn.wickets);
      }
    }
  });

  it('no bowler bowls more than 4 overs or two overs in a row', () => {
    for (const { balls, game } of games) {
      for (const inn of game.innings) for (const b of inn.bowlers) expect(b.legalBalls).toBeLessThanOrEqual(24);
      const overBowler = new Map<string, string>();
      for (const b of balls) overBowler.set(`${b.innings}-${b.over}`, b.bowler);
      for (const [key, bowler] of overBowler) {
        const [inn, over] = key.split('-').map(Number);
        const prev = overBowler.get(`${inn}-${over - 1}`);
        if (prev) expect(prev).not.toBe(bowler);
      }
    }
  });

  it('ball index runs 1..6 within an over and over numbers are 1-based', () => {
    for (const { balls } of games) {
      for (const b of balls) {
        expect(b.over).toBeGreaterThanOrEqual(1);
        expect(b.over).toBeLessThanOrEqual(20);
        expect(b.ball).toBeGreaterThanOrEqual(1);
        expect(b.ball).toBeLessThanOrEqual(6);
      }
    }
  });

  it('every game ends with a sensible result and innings 2 never overshoots the chase by more than a six', () => {
    for (const { game } of games) {
      expect(game.complete).toBe(true);
      expect(game.result).toMatch(/won by|tied/);
      const [, second] = game.innings;
      if (second.endReason === 'target') expect(second.runs - game.target!).toBeLessThan(6);
    }
  });

  it('produces realistic T20 totals on average (120-230)', () => {
    const firsts = games.map((g) => g.game.innings[0].runs);
    const avg = firsts.reduce((a, b) => a + b, 0) / firsts.length;
    expect(avg).toBeGreaterThan(120);
    expect(avg).toBeLessThan(230);
  });

  it('folding the stored balls reproduces the exact same state (the scoreboard is derived, never stored)', () => {
    for (const { balls, game } of games.slice(0, 10)) {
      const folded = foldGame('demo', game.gameNo, balls);
      expect(folded.innings.map((i) => [i.runs, i.wickets, i.legalBalls])).toEqual(
        game.innings.map((i) => [i.runs, i.wickets, i.legalBalls]),
      );
      expect(folded.result).toBe(game.result);
    }
  });
});

describe('HMAC RNG determinism', () => {
  it('the same secret + seq gives the same delivery on any instance (failover safe)', () => {
    const a = playGame('shared-secret');
    // "Another instance" rebuilds the state from the first 37 balls and continues.
    const resumed = foldGame('demo', 1, a.balls.slice(0, 37));
    const { ball } = nextBall(resumed, createRng('shared-secret', 'demo', 1, 38), { matchId: 'demo', seq: 38, ts: 38_000 });
    expect(ball).toEqual(a.balls[37]);
  });

  it('a different secret gives a different match (fans cannot predict balls from public code)', () => {
    const a = playGame('secret-one');
    const b = playGame('secret-two');
    expect(a.balls.slice(0, 30).map((x) => x.runs)).not.toEqual(b.balls.slice(0, 30).map((x) => x.runs));
  });
});

describe('pointerAfter (prediction locking)', () => {
  it('marks the over as started after its first delivery and moves to the next over after 6 legal balls', () => {
    let game = newGame('demo', 1);
    expect(pointerAfter(game)).toEqual({ gameNo: 1, innings: 1, over: 1, overStarted: false });
    let seq = 1;
    const step = () => {
      const r = nextBall(game, createRng('p', 'demo', 1, seq), { matchId: 'demo', seq, ts: 0 });
      game = r.next;
      seq++;
      return r.ball;
    };
    step();
    expect(pointerAfter(game).overStarted).toBe(true);
    while (game.innings[0].legalBalls < 6) step();
    expect(pointerAfter(game)).toEqual({ gameNo: 1, innings: 1, over: 2, overStarted: false });
  });

  it('points at the next game once a game is complete', () => {
    const { game } = playGame('done');
    expect(pointerAfter(game)).toEqual({ gameNo: 2, innings: 1, over: 1, overStarted: false });
  });
});

describe('forced outcomes (admin inject)', () => {
  it('forces a wicket, a six and a wide', () => {
    const g = newGame('demo', 1);
    const w = nextBall(g, createRng('f', 'demo', 1, 1), { matchId: 'demo', seq: 1, ts: 0, force: 'wicket' });
    expect(w.ball.isWicket).toBe(true);
    const s = nextBall(w.next, createRng('f', 'demo', 1, 2), { matchId: 'demo', seq: 2, ts: 0, force: 'six' });
    expect(s.ball.batterRuns).toBe(6);
    const wd = nextBall(s.next, createRng('f', 'demo', 1, 3), { matchId: 'demo', seq: 3, ts: 0, force: 'wide' });
    expect(wd.ball.isLegal).toBe(false);
    expect(wd.ball.extras.type).toBe('wide');
  });
});

it('applyBall is the only writer: a manual wide does not count as a ball faced', () => {
  const g = newGame('demo', 1);
  const { ball } = nextBall(g, createRng('x', 'demo', 1, 1), { matchId: 'demo', seq: 1, ts: 0, force: 'wide' });
  const g2 = newGame('demo', 1);
  applyBall(g2, ball);
  expect(g2.innings[0].batters[0].balls).toBe(0);
  expect(g2.innings[0].extras.wide).toBe(1);
});
