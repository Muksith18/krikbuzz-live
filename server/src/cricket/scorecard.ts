/** Turns a folded GameState into the scorecard JSON the UI and "Ask the match" use. */
import { oversString, scoreOf, type GameState, type InningsState } from './game';

const round2 = (n: number) => Math.round(n * 100) / 100;

export function inningsCard(game: GameState, inn: InningsState) {
  return {
    innings: inn.innings,
    battingTeam: inn.battingTeam,
    bowlingTeam: inn.bowlingTeam,
    score: scoreOf(game, inn),
    complete: inn.complete,
    endReason: inn.endReason,
    extras: { ...inn.extras, total: inn.extras.wide + inn.extras.noball + inn.extras.bye + inn.extras.legbye },
    fours: inn.fours,
    sixes: inn.sixes,
    batting: inn.batters.map((b) => ({
      name: b.name,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: b.balls ? round2((b.runs * 100) / b.balls) : 0,
      status: b.out
        ? `${b.out.kind}${b.out.fielder && b.out.kind !== 'bowled' && b.out.kind !== 'lbw' ? ` (${b.out.fielder})` : ''}${b.outBowler ? ` b ${b.outBowler}` : ''}`
        : 'not out',
      out: !!b.out,
      onStrike: !inn.complete && !b.out && inn.striker === b.name,
      atCrease: !inn.complete && !b.out && (inn.striker === b.name || inn.nonStriker === b.name),
    })),
    bowling: inn.bowlers.map((b) => ({
      name: b.name,
      overs: oversString(b.legalBalls),
      maidens: b.maidens,
      runs: b.runs,
      wickets: b.wickets,
      economy: b.legalBalls ? round2((b.runs * 6) / b.legalBalls) : 0,
      wides: b.wides,
      noballs: b.noballs,
      dots: b.dots,
    })),
    fallOfWickets: inn.fallOfWickets,
    partnerships: inn.partnerships,
    overRuns: inn.overRuns.map((r, i) => ({ over: i + 1, runs: r ?? 0 })),
    currentBowler: inn.currentBowler,
  };
}

export function scorecard(game: GameState) {
  return {
    matchId: game.matchId,
    gameNo: game.gameNo,
    teams: game.teams,
    target: game.target,
    complete: game.complete,
    result: game.result,
    lastBallSeq: game.lastSeq,
    innings: game.innings.map((inn) => inningsCard(game, inn)),
  };
}

export type Scorecard = ReturnType<typeof scorecard>;
