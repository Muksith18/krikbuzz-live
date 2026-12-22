/**
 * The cricket engine: pure functions, no I/O.
 *
 *  - applyBall(game, ball)   folds one stored delivery into the game state.
 *                            The scoreboard is ALWAYS derived by folding balls,
 *                            so it is correct "to the ball" by construction.
 *  - nextBall(game, rng, …)  generates the next delivery (simulator only) and
 *                            returns it with the new state; the input is untouched.
 */
import type { Ball, ExtrasType, ScoreSnapshot, Wicket, WicketKind } from '@krikbuzz/shared';
import { KEEPER_INDEX, findTeam, teamsForGame, type Player, type Team } from './players';

export const MAX_OVERS = 20;
export const BALLS_PER_INNINGS = MAX_OVERS * 6;
export const MAX_OVERS_PER_BOWLER = 4;

export interface BatterStats {
  name: string;
  order: number;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: Wicket | null;
  /** bowler credited with the wicket, if any */
  outBowler: string | null;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  runs: number;
  wickets: number;
  wides: number;
  noballs: number;
  dots: number;
  maidens: number;
}

export interface FallOfWicket {
  wicket: number;
  runs: number;
  overs: string;
  playerOut: string;
  ballSeq: number;
}

export interface Partnership {
  wicket: number; // the wicket this partnership was for (1 = opening stand)
  batters: [string, string];
  runs: number;
  balls: number;
}

export interface InningsState {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: Record<ExtrasType, number>;
  batters: BatterStats[];
  bowlers: BowlerStats[];
  striker: string;
  nonStriker: string;
  nextBatterIdx: number;
  currentBowler: string | null;
  prevOverBowler: string | null;
  /** legal balls in the current (unfinished) over */
  legalInOver: number;
  /** deliveries of any kind (incl. wides) bowled in the current over */
  deliveriesInOver: number;
  /** runs conceded per over (index 0 = over 1), extras included */
  overRuns: number[];
  /** runs conceded by the bowler in the current over (for maidens) */
  bowlerRunsThisOver: number;
  freeHitNext: boolean;
  fallOfWickets: FallOfWicket[];
  partnerships: Partnership[];
  fours: number;
  sixes: number;
  complete: boolean;
  endReason: 'overs' | 'allout' | 'target' | null;
  firstSeq: number | null;
  lastSeq: number | null;
}

export interface GameState {
  matchId: string;
  gameNo: number;
  teams: [string, string]; // [batting first, bowling first]
  innings: InningsState[];
  target: number | null;
  complete: boolean;
  result: string | null;
  winner: string | null;
  startSeq: number | null;
  lastSeq: number;
}

/** Where the match "is" after the last delivery: drives prediction locking. */
export interface Pointer {
  gameNo: number;
  innings: 1 | 2;
  over: number;
  overStarted: boolean;
}

// ---------------------------------------------------------------------------
// State construction and folding
// ---------------------------------------------------------------------------

export function newGame(matchId: string, gameNo: number): GameState {
  const { batFirst, bowlFirst } = teamsForGame(gameNo);
  return {
    matchId,
    gameNo,
    teams: [batFirst.name, bowlFirst.name],
    innings: [],
    target: null,
    complete: false,
    result: null,
    winner: null,
    startSeq: null,
    lastSeq: 0,
  };
}

function newInnings(innings: 1 | 2, batting: Team, bowling: Team): InningsState {
  const [a, b] = batting.players;
  return {
    innings,
    battingTeam: batting.name,
    bowlingTeam: bowling.name,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: { wide: 0, noball: 0, bye: 0, legbye: 0 },
    batters: [blankBatter(a.name, 1), blankBatter(b.name, 2)],
    bowlers: [],
    striker: a.name,
    nonStriker: b.name,
    nextBatterIdx: 2,
    currentBowler: null,
    prevOverBowler: null,
    legalInOver: 0,
    deliveriesInOver: 0,
    overRuns: [],
    bowlerRunsThisOver: 0,
    freeHitNext: false,
    fallOfWickets: [],
    partnerships: [{ wicket: 1, batters: [a.name, b.name], runs: 0, balls: 0 }],
    fours: 0,
    sixes: 0,
    complete: false,
    endReason: null,
    firstSeq: null,
    lastSeq: null,
  };
}

function blankBatter(name: string, order: number): BatterStats {
  return { name, order, runs: 0, balls: 0, fours: 0, sixes: 0, out: null, outBowler: null };
}

/** The innings the next delivery belongs to, creating innings 2 when innings 1 is done. */
function currentInnings(game: GameState): InningsState {
  let inn = game.innings[game.innings.length - 1];
  if (!inn) {
    inn = newInnings(1, findTeam(game.teams[0]), findTeam(game.teams[1]));
    game.innings.push(inn);
  } else if (inn.complete && inn.innings === 1) {
    inn = newInnings(2, findTeam(game.teams[1]), findTeam(game.teams[0]));
    game.innings.push(inn);
  }
  return inn;
}

export function oversString(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function scoreOf(game: GameState, inn: InningsState): ScoreSnapshot {
  const target = inn.innings === 2 ? game.target : null;
  const remainingBalls = BALLS_PER_INNINGS - inn.legalBalls;
  return {
    runs: inn.runs,
    wickets: inn.wickets,
    overs: oversString(inn.legalBalls),
    legalBalls: inn.legalBalls,
    runRate: inn.legalBalls ? round2((inn.runs * 6) / inn.legalBalls) : 0,
    target,
    requiredRate:
      target !== null && remainingBalls > 0 && !inn.complete
        ? round2((Math.max(0, target - inn.runs) * 6) / remainingBalls)
        : null,
  };
}

function getBowler(inn: InningsState, name: string): BowlerStats {
  let b = inn.bowlers.find((x) => x.name === name);
  if (!b) {
    b = { name, legalBalls: 0, runs: 0, wickets: 0, wides: 0, noballs: 0, dots: 0, maidens: 0 };
    inn.bowlers.push(b);
  }
  return b;
}

function getBatter(inn: InningsState, name: string): BatterStats {
  let b = inn.batters.find((x) => x.name === name);
  if (!b) {
    b = blankBatter(name, inn.batters.length + 1);
    inn.batters.push(b);
  }
  return b;
}

/**
 * Fold one delivery into the game state (mutates `game`).
 * This is the single source of truth for scoring rules.
 */
export function applyBall(game: GameState, ball: Ball): void {
  if (game.startSeq === null) game.startSeq = ball.seq;
  game.lastSeq = ball.seq;
  const inn = currentInnings(game);
  if (inn.firstSeq === null) inn.firstSeq = ball.seq;
  inn.lastSeq = ball.seq;

  const extrasType = ball.extras.type;
  const bowler = getBowler(inn, ball.bowler);
  inn.currentBowler = ball.bowler;
  const striker = getBatter(inn, ball.batter);

  // --- runs ---------------------------------------------------------------
  inn.runs += ball.runs;
  if (extrasType) inn.extras[extrasType] += ball.extras.runs;
  const overIdx = ball.over - 1;
  inn.overRuns[overIdx] = (inn.overRuns[overIdx] ?? 0) + ball.runs;

  // Batter: a wide is not a ball faced; a no-ball is.
  if (extrasType !== 'wide') striker.balls += 1;
  striker.runs += ball.batterRuns;
  if (ball.batterRuns === 4) {
    striker.fours += 1;
    inn.fours += 1;
  }
  if (ball.batterRuns === 6) {
    striker.sixes += 1;
    inn.sixes += 1;
  }

  // Bowler: byes and leg-byes are not charged to the bowler.
  const charged = ball.batterRuns + (extrasType === 'wide' || extrasType === 'noball' ? ball.extras.runs : 0);
  bowler.runs += charged;
  inn.bowlerRunsThisOver += charged;
  if (extrasType === 'wide') bowler.wides += 1;
  if (extrasType === 'noball') bowler.noballs += 1;
  if (ball.isLegal) {
    bowler.legalBalls += 1;
    if (ball.runs === 0) bowler.dots += 1;
  }

  const part = inn.partnerships[inn.partnerships.length - 1];
  part.runs += ball.runs;
  if (ball.isLegal) part.balls += 1;

  inn.deliveriesInOver += 1;
  if (ball.isLegal) {
    inn.legalBalls += 1;
    inn.legalInOver += 1;
  }

  // Free hit: the delivery after a no-ball; carries over a wide.
  inn.freeHitNext = extrasType === 'noball' ? true : ball.isLegal ? false : inn.freeHitNext;

  // --- strike rotation ------------------------------------------------------
  const ran =
    extrasType === 'wide'
      ? ball.extras.runs - 1
      : extrasType === 'bye' || extrasType === 'legbye'
        ? ball.extras.runs
        : ball.batterRuns;
  // Boundaries (4/6) are even, so odd "ran" means the batters crossed.
  if (ran % 2 === 1) [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];

  // --- wicket ------------------------------------------------------------------
  if (ball.isWicket && ball.wicket) {
    inn.wickets += 1;
    const out = getBatter(inn, ball.wicket.playerOut);
    out.out = ball.wicket;
    if (ball.wicket.kind !== 'run out') {
      out.outBowler = ball.bowler;
      bowler.wickets += 1;
    }
    inn.fallOfWickets.push({
      wicket: inn.wickets,
      runs: inn.runs,
      overs: oversString(inn.legalBalls),
      playerOut: ball.wicket.playerOut,
      ballSeq: ball.seq,
    });
    if (inn.wickets < 10) {
      const team = findTeam(inn.battingTeam);
      const incoming = team.players[inn.nextBatterIdx].name;
      inn.nextBatterIdx += 1;
      getBatter(inn, incoming);
      if (inn.striker === ball.wicket.playerOut) inn.striker = incoming;
      else inn.nonStriker = incoming;
      inn.partnerships.push({ wicket: inn.wickets + 1, batters: [inn.striker, inn.nonStriker], runs: 0, balls: 0 });
    }
  }

  // --- end of over ------------------------------------------------------------
  if (ball.isLegal && inn.legalInOver === 6) {
    if (inn.bowlerRunsThisOver === 0) bowler.maidens += 1;
    [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];
    inn.prevOverBowler = ball.bowler;
    inn.currentBowler = null;
    inn.legalInOver = 0;
    inn.deliveriesInOver = 0;
    inn.bowlerRunsThisOver = 0;
  }

  // --- end of innings / game -------------------------------------------------------
  if (inn.innings === 2 && game.target !== null && inn.runs >= game.target) {
    inn.complete = true;
    inn.endReason = 'target';
  } else if (inn.wickets >= 10) {
    inn.complete = true;
    inn.endReason = 'allout';
  } else if (inn.legalBalls >= BALLS_PER_INNINGS) {
    inn.complete = true;
    inn.endReason = 'overs';
  }
  if (inn.complete) {
    if (inn.innings === 1) {
      game.target = inn.runs + 1;
    } else {
      finishGame(game);
    }
  }
}

function finishGame(game: GameState): void {
  const [first, second] = game.innings;
  game.complete = true;
  if (second.runs >= (game.target ?? Infinity)) {
    const margin = 10 - second.wickets;
    game.winner = second.battingTeam;
    game.result = `${second.battingTeam} won by ${margin} wicket${margin === 1 ? '' : 's'}`;
  } else if (second.runs === first.runs) {
    game.winner = null;
    game.result = 'Match tied';
  } else {
    const margin = first.runs - second.runs;
    game.winner = first.battingTeam;
    game.result = `${first.battingTeam} won by ${margin} run${margin === 1 ? '' : 's'}`;
  }
}

/** Rebuild a game's state from its stored balls (used on leader takeover, scorecards, Ask). */
export function foldGame(matchId: string, gameNo: number, balls: Ball[]): GameState {
  const game = newGame(matchId, gameNo);
  for (const b of balls) applyBall(game, b);
  return game;
}

export function liveInnings(game: GameState): InningsState | null {
  return game.innings[game.innings.length - 1] ?? null;
}

/** Where the next delivery will happen. Used to lock predictions. */
export function pointerAfter(game: GameState): Pointer {
  if (game.complete) return { gameNo: game.gameNo + 1, innings: 1, over: 1, overStarted: false };
  const inn = liveInnings(game);
  if (!inn) return { gameNo: game.gameNo, innings: 1, over: 1, overStarted: false };
  if (inn.complete) return { gameNo: game.gameNo, innings: 2, over: 1, overStarted: false };
  return {
    gameNo: game.gameNo,
    innings: inn.innings,
    over: Math.floor(inn.legalBalls / 6) + 1,
    overStarted: inn.deliveriesInOver > 0,
  };
}

// ---------------------------------------------------------------------------
// Delivery generation (simulator)
// ---------------------------------------------------------------------------

function phaseOf(over: number): 'powerplay' | 'middle' | 'death' {
  if (over <= 6) return 'powerplay';
  if (over <= 15) return 'middle';
  return 'death';
}

function pickWeighted<T>(items: Array<[T, number]>, u: number): T {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let x = u * total;
  for (const [item, w] of items) {
    if ((x -= w) < 0) return item;
  }
  return items[items.length - 1][0];
}

function chooseBowler(inn: InningsState, u: number, over: number): string {
  const team = findTeam(inn.bowlingTeam);
  const oversBowled = (name: string) => Math.floor((inn.bowlers.find((b) => b.name === name)?.legalBalls ?? 0) / 6);
  const candidates = team.players.filter(
    (p) => p.bowlSkill > 0 && p.name !== inn.prevOverBowler && oversBowled(p.name) < MAX_OVERS_PER_BOWLER,
  );
  const pool = candidates.length ? candidates : team.players.filter((p) => p.name !== inn.prevOverBowler);
  const death = phaseOf(over) === 'death';
  return pickWeighted(
    pool.map((p) => [p.name, p.bowlSkill ** (death ? 3 : 1.5)] as [string, number]),
    u,
  );
}

const RUN_WEIGHTS: Record<'powerplay' | 'middle' | 'death', Array<[number, number]>> = {
  powerplay: [[0, 0.38], [1, 0.34], [2, 0.08], [3, 0.01], [4, 0.13], [6, 0.06]],
  middle: [[0, 0.35], [1, 0.42], [2, 0.1], [3, 0.01], [4, 0.08], [6, 0.04]],
  death: [[0, 0.28], [1, 0.33], [2, 0.1], [3, 0.01], [4, 0.15], [6, 0.13]],
};

function batterRunsOutcome(batter: Player, phase: 'powerplay' | 'middle' | 'death', u: number): number {
  const weights = RUN_WEIGHTS[phase].map(([r, w]): [number, number] => {
    if (r === 4 || r === 6) return [r, w * batter.aggression * batter.batSkill];
    if (r === 0) return [r, w / batter.batSkill];
    return [r, w];
  });
  return pickWeighted(weights, u);
}

export type ForcedOutcome = 'wicket' | 'four' | 'six' | 'wide' | 'noball';

export interface Generated {
  ball: Ball;
  next: GameState;
}

/**
 * Generate the next delivery. Pure: returns the new state and leaves `game` untouched,
 * so a failed (fenced) DB insert can simply be discarded.
 */
export function nextBall(
  game: GameState,
  rng: () => number,
  meta: { matchId: string; seq: number; ts: number; force?: ForcedOutcome },
): Generated {
  const next = structuredClone(game);
  const inn = currentInnings(next);
  const over = Math.floor(inn.legalBalls / 6) + 1;
  const phase = phaseOf(over);
  const u = Array.from({ length: 8 }, rng);

  const bowlerName = inn.currentBowler ?? chooseBowler(inn, u[0], over);
  const bowlingTeam = findTeam(inn.bowlingTeam);
  const battingTeam = findTeam(inn.battingTeam);
  const bowler = bowlingTeam.players.find((p) => p.name === bowlerName)!;
  const batter = battingTeam.players.find((p) => p.name === inn.striker)!;
  const freeHit = inn.freeHitNext;

  let extrasType: ExtrasType | null = null;
  let extrasRuns = 0;
  let batterRuns = 0;
  let wicket: Wicket | null = null;

  // Chasing pressure raises risk-taking (more boundaries and more wickets).
  const reqRate = scoreOf(next, inn).requiredRate ?? 0;
  const pressure = inn.innings === 2 && reqRate > 11 ? 1.3 : 1;

  if (u[1] < 0.035) {
    extrasType = 'wide';
    extrasRuns = u[2] < 0.04 ? 5 : 1; // occasionally the wide runs away for four more
  } else if (u[1] < 0.045) {
    extrasType = 'noball';
    extrasRuns = 1;
    batterRuns = batterRunsOutcome(batter, phase, u[3]);
  } else {
    const phaseW = phase === 'death' ? 1.35 : phase === 'powerplay' ? 0.95 : 1;
    const pWicket = (0.042 * bowler.bowlSkill * phaseW * pressure) / batter.batSkill;
    if (!freeHit && u[2] < pWicket) {
      const kind = pickWeighted<WicketKind>(
        [['caught', 0.55], ['bowled', 0.2], ['lbw', 0.13], ['run out', 0.07], ['stumped', 0.05]],
        u[3],
      );
      const fielders = bowlingTeam.players;
      const fielder =
        kind === 'stumped'
          ? fielders[KEEPER_INDEX].name
          : kind === 'caught' || kind === 'run out'
            ? fielders[Math.floor(u[4] * fielders.length)].name
            : null;
      // A run-out can happen to either batter.
      const playerOut = kind === 'run out' && u[5] < 0.4 ? inn.nonStriker : inn.striker;
      wicket = { kind, playerOut, fielder };
    } else if (u[4] < 0.025) {
      extrasType = u[5] < 0.5 ? 'bye' : 'legbye';
      extrasRuns = u[6] < 0.15 ? 4 : 1;
    } else {
      batterRuns = batterRunsOutcome(batter, phase, u[5]);
      if (pressure > 1 && batterRuns === 0 && u[6] < 0.15) batterRuns = 4;
    }
  }

  // Admin "inject": force the outcome of this delivery (used for demos and tests).
  if (meta.force) {
    extrasType = null;
    extrasRuns = 0;
    batterRuns = 0;
    wicket = null;
    if (meta.force === 'wide' || meta.force === 'noball') {
      extrasType = meta.force;
      extrasRuns = 1;
    } else if (meta.force === 'four') batterRuns = 4;
    else if (meta.force === 'six') batterRuns = 6;
    else if (meta.force === 'wicket') {
      // On a free hit only a run-out is possible.
      wicket = freeHit
        ? { kind: 'run out', playerOut: inn.striker, fielder: bowlingTeam.players[1].name }
        : { kind: 'bowled', playerOut: inn.striker, fielder: null };
    }
  }

  const isLegal = extrasType !== 'wide' && extrasType !== 'noball';
  const runs = batterRuns + extrasRuns;
  const ball: Ball = {
    type: 'ball',
    seq: meta.seq,
    matchId: meta.matchId,
    gameNo: next.gameNo,
    innings: inn.innings,
    over,
    ball: inn.legalInOver + 1,
    isLegal,
    runs,
    batterRuns,
    extras: { type: extrasType, runs: extrasRuns },
    isWicket: wicket !== null,
    wicket,
    batter: inn.striker,
    nonStriker: inn.nonStriker,
    bowler: bowlerName,
    battingTeam: inn.battingTeam,
    bowlingTeam: inn.bowlingTeam,
    freeHit,
    score: scoreOf(next, inn), // placeholder, replaced after applyBall below
    ts: meta.ts,
    commentary: null,
  };
  applyBall(next, ball);
  ball.score = scoreOf(next, next.innings[ball.innings - 1]);
  return { ball, next };
}
