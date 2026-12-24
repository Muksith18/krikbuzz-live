/**
 * G2: an AI innings summary with 3 highlights when an innings ends.
 * Candidate highlights are COMPUTED from the data (top score, best bowling, most
 * expensive over, biggest partnership, key wicket); the LLM only writes them up,
 * and every line passes groundingGuard (facts mode) or falls back to its template.
 */
import type { InningsSummary } from '@krikbuzz/shared';
import type { GameState } from '../cricket/game';
import { oversString } from '../cricket/game';
import { AiGateway, parseJsonReply } from './gateway';
import { groundingGuard, numbersIn, unitsIn, type GuardFacts } from './guard';

interface Candidate {
  facts: Record<string, unknown>;
  template: string;
  names: string[];
}

export function summaryCandidates(game: GameState, inningsNo: 1 | 2): { headline: string; candidates: Candidate[]; headlineFacts: Record<string, unknown> } {
  const inn = game.innings[inningsNo - 1];
  const headlineFacts = { team: inn.battingTeam, runs: inn.runs, wickets: inn.wickets, overs: oversString(inn.legalBalls), target: inningsNo === 1 ? inn.runs + 1 : game.target, result: game.result };
  const headline =
    inningsNo === 1
      ? `${inn.battingTeam} post ${inn.runs}/${inn.wickets} in ${oversString(inn.legalBalls)} overs; ${inn.bowlingTeam} need ${inn.runs + 1} to win.`
      : `${inn.battingTeam} finish on ${inn.runs}/${inn.wickets}. ${game.result ?? ''}`.trim();
  const c: Candidate[] = [];

  const top = [...inn.batters].sort((a, b) => b.runs - a.runs)[0];
  if (top && top.runs > 0) {
    c.push({ facts: { name: top.name, runs: top.runs, balls: top.balls, fours: top.fours, sixes: top.sixes }, template: `${top.name} top-scored with ${top.runs} off ${top.balls} (${top.fours} fours, ${top.sixes} sixes).`, names: [top.name] });
  }
  const bowler = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  if (bowler) {
    c.push({ facts: { name: bowler.name, wickets: bowler.wickets, runs: bowler.runs, overs: oversString(bowler.legalBalls) }, template: `${bowler.name} led the bowling with ${bowler.wickets}/${bowler.runs} from ${oversString(bowler.legalBalls)} overs.`, names: [bowler.name] });
  }
  const overs = inn.overRuns.map((r, i) => ({ over: i + 1, runs: r ?? 0 }));
  const dear = [...overs].sort((a, b) => b.runs - a.runs)[0];
  if (dear) c.push({ facts: { over: dear.over, runs: dear.runs, team: inn.battingTeam }, template: `The biggest over was over ${dear.over}, which went for ${dear.runs} runs.`, names: [] });
  const part = [...inn.partnerships].sort((a, b) => b.runs - a.runs)[0];
  if (part && part.runs > 0) c.push({ facts: { batters: part.batters, runs: part.runs, balls: part.balls }, template: `The best stand was ${part.runs} off ${part.balls} balls between ${part.batters[0]} and ${part.batters[1]}.`, names: [...part.batters] });
  if (inn.fours + inn.sixes > 0) c.push({ facts: { fours: inn.fours, sixes: inn.sixes }, template: `${inn.battingTeam} hit ${inn.fours} fours and ${inn.sixes} sixes.`, names: [inn.battingTeam] });
  return { headline, candidates: c.slice(0, 3), headlineFacts };
}

/** Each line is checked against its OWN facts, so one player's figures can't end up in another's sentence. */
function guardFacts(facts: Record<string, unknown>, names: string[], headlineFacts: Record<string, unknown>): GuardFacts {
  const f = facts as Record<string, any>;
  return {
    numbers: numbersIn(facts),
    units: unitsIn(facts),
    names: [...names, String(headlineFacts.team ?? '')],
    events: {
      wicket: (f.wickets ?? 0) > 0 || (Number(headlineFacts.wickets) || 0) > 0,
      four: (f.fours ?? 0) > 0,
      six: (f.sixes ?? 0) > 0,
      wide: false,
      noball: false,
      dot: false,
      freeHit: false,
    },
  };
}

const SYSTEM = `You write a short end-of-innings summary for cricket fans.
You get a draft headline and up to 3 highlights, each with its facts. Rewrite each in a vivid but factual broadcast style.
Use ONLY those facts; never add numbers, names, records or events. Keep numbers exactly as given. Each line under 25 words.
Reply JSON only: {"headline":"...","highlights":["...","...","..."]}`;

/** `ai` is null when nobody is watching: the template summary is stored and no quota is used. */
export async function buildInningsSummary(ai: AiGateway | null, game: GameState, inningsNo: 1 | 2): Promise<InningsSummary> {
  const { headline, candidates, headlineFacts } = summaryCandidates(game, inningsNo);
  const base: InningsSummary = {
    matchId: game.matchId,
    gameNo: game.gameNo,
    innings: inningsNo,
    headline,
    highlights: candidates.map((c) => c.template),
    aiGenerated: false,
  };
  if (!ai) return base;
  const r = await ai.complete({
    purpose: 'summary',
    tier: 'smart',
    system: SYSTEM,
    user: JSON.stringify({ headline: { draft: headline, facts: headlineFacts }, highlights: candidates.map((c) => ({ draft: c.template, facts: c.facts })) }),
    json: true,
    maxTokens: 300,
    temperature: 0.6,
    timeoutMs: 10_000,
  });
  if (!r) return base;
  const j = parseJsonReply<{ headline?: string; highlights?: unknown[] }>(r.text);
  if (!j) return base;
  let anyAi = false;
  const hl = typeof j.headline === 'string' && groundingGuard(j.headline, guardFacts(headlineFacts, [String(headlineFacts.team)], headlineFacts), 'facts').ok ? j.headline : headline;
  if (hl !== headline) anyAi = true;
  const highlights = candidates.map((c, i) => {
    const line = Array.isArray(j.highlights) && typeof j.highlights[i] === 'string' ? (j.highlights[i] as string) : '';
    const ok = line && groundingGuard(line, guardFacts(c.facts, c.names, headlineFacts), 'facts').ok;
    ai.recordGuard('summary', !!ok);
    if (ok) anyAi = true;
    return ok ? line : c.template;
  });
  return { ...base, headline: hl, highlights, aiGenerated: anyAi };
}
