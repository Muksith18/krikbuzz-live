/**
 * groundingGuard: the single gate every AI-written sentence must pass.
 * "How do you stop the AI from inventing stats?"  ->  this file.
 *
 *  1. NUMBERS: every number in the text (digits, number words, "fifty", "century",
 *     ordinals) must be one of the numbers in the facts (incl. pre-computed derived
 *     values like strike rate / economy, compared at 1-2 decimals).
 *     And it must be used for the right thing: "9 off 21 balls" is rejected when the facts
 *     say 21 off 9, because 9 is not a "runs" fact and 21 is not a "balls" fact.
 *  2. NAMES: every capitalised word that isn't sentence-initial or common English must
 *     belong to a player/team that is actually in the facts.
 *  3. EVENTS: event words must match what happened:
 *       ball mode  -> that ball's flags (no "wicket" on a dot ball, no "six" on a single)
 *       facts mode -> the facts contain such an event (Ask answers, innings summaries)
 * Fail any check -> the caller uses the deterministic template instead.
 */
import { ROSTER_NAMES } from '../cricket/players';
import { checkBlocklist } from '../chat/blocklist';

/** What a number in a sentence can count. */
export type Unit = 'runs' | 'balls' | 'wickets' | 'overs' | 'fours' | 'sixes';
export type Units = Record<Unit, number[]>;

export interface GuardFacts {
  numbers: number[];
  /** the same numbers, grouped by what they count */
  units: Units;
  names: string[];
  events: { wicket: boolean; four: boolean; six: boolean; wide: boolean; noball: boolean; dot: boolean; freeHit: boolean };
}

export interface GuardResult {
  ok: boolean;
  reason: string | null;
}

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ORDINALS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12,
  thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20,
};
const SPECIAL: Record<string, number> = { century: 100, hundred: 100, 'half-century': 50, ton: 100, 'hat-trick': 3, hattrick: 3, double: 2, treble: 3, single: 1, couple: 2 };

/** Every number mentioned in the text (as numeric values). "four"/"six" are handled as events too. */
export function extractNumbers(text: string): number[] {
  const out: number[] = [];
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/\d+(?:\.\d+)?/g)) out.push(Number(m[0]));
  const words = lower.replace(/[^a-z\- ]/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w in TENS) {
      const next = words[i + 1]?.replace(/^-/, '');
      if (next && next in UNITS && UNITS[next] < 10 && UNITS[next] > 0) {
        out.push(TENS[w] + UNITS[next]);
        i++;
      } else out.push(TENS[w]);
    } else if (w.includes('-') && w.split('-')[0] in TENS && w.split('-')[1] in UNITS) {
      out.push(TENS[w.split('-')[0]] + UNITS[w.split('-')[1]]);
    } else if (w in UNITS && w !== 'four' && w !== 'six' && w !== 'one') {
      // "one" is too common ("one of the best") to treat as a statistic
      out.push(UNITS[w]);
    } else if (w in ORDINALS && w !== 'first' && w !== 'second') {
      out.push(ORDINALS[w]);
    } else if (w in SPECIAL && w !== 'single' && w !== 'double' && w !== 'couple') {
      out.push(SPECIAL[w]);
    }
  }
  return out;
}

function numberAllowed(n: number, allowed: number[]): boolean {
  // Exact, or the fact rounded to 1 or 2 decimals ("strike rate 133.33" may be said as 133.3).
  return allowed.some((a) => a === n || Math.round(a * 10) / 10 === n || Math.round(a * 100) / 100 === n);
}

/** Common capitalised words that are not names. */
const COMMON = new Set(
  `a an the he she they it its his her their this that these those what who which where when why how and but or so now then
  out four six wide wides no not yes only just another big huge lovely great excellent superb brilliant shot delivery edge caught
  bowled stumped lbw run runs rate required wicket wickets ball balls score scored top scorer best bowling bowler batting batter
  partnership extras byes bye leg free hit over overs innings game match target in on at with after before off to of for from by
  up down back into through over-the-wicket round dot single double boundary maximum rope full length short good wonderful
  terrific what's that's he's it's there's here's i i'm we you oh ooh wow and-a sharp quick slower yorker bouncer cover drive
  pull cut sweep flick glance straight long mid deep fine square point gully slip keeper umpire crowd fans chase chasing need
  needs needed win won tied tie result team side end start powerplay death middle first second third last next well played
  beautiful cracking smashed dispatched clears clear cleared timber gone departs walks back pavilion captain skipper`.split(/\s+/),
);

/** Proper-noun words that must come from the facts (player and team names). */
function nameTokensOk(text: string, names: string[]): { ok: boolean; bad: string | null } {
  const allowedTokens = new Set(names.flatMap((n) => n.split(/\s+/)).map((t) => t.toLowerCase()));
  const rosterTokens = new Set(ROSTER_NAMES.flatMap((n) => n.split(/\s+/)).map((t) => t.toLowerCase()));
  const sentences = text.split(/(?<=[.!?])\s+|\n+/);
  for (const s of sentences) {
    const tokens = s.match(/[A-Za-z][A-Za-z'’\-]*/g) ?? [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i].replace(/['’]s$/i, '');
      const lower = tok.toLowerCase();
      if (!/^[A-Z]/.test(tok)) continue; // only capitalised words can be names
      if (i === 0 && COMMON.has(lower)) continue; // sentence-initial common word
      if (COMMON.has(lower) && tok !== tok.toUpperCase()) continue;
      if (tok === tok.toUpperCase() && COMMON.has(lower)) continue; // "OUT!", "SIX!"
      if (allowedTokens.has(lower)) continue;
      if (i === 0 && !rosterTokens.has(lower)) continue; // sentence-initial ordinary word
      return { ok: false, bad: tok };
    }
  }
  return { ok: true, bad: null };
}

const RE = {
  wicket: /\b(wicket|wickets|caught|lbw|stumped|run[- ]?out|dismissed|timber|castled|bowled him|clean bowled|is out|he'?s out|out!|departs|walks back|gone!)\b/i,
  four: /\b(four|fours|boundary|boundaries)\b/i,
  six: /\b(six|sixes|maximum|maximums|into the stands|over the rope)\b/i,
  wide: /\b(wide|wides)\b/i,
  noball: /\b(no[- ]?ball|no[- ]?balls|overstep)\b/i,
  freeHit: /\bfree[- ]?hit\b/i,
  dot: /\bdot\b/i,
};

/** Which facts field counts what. Fields not listed (economy, strike rate…) have no unit. */
const UNIT_OF_KEY: Record<string, Unit> = {
  runs: 'runs', need: 'runs', target: 'runs', teamRuns: 'runs', total: 'runs',
  balls: 'balls', ballsLeft: 'balls', dots: 'balls',
  wickets: 'wickets', wicket: 'wickets',
  overs: 'overs', n: 'overs',
  fours: 'fours', inningsFours: 'fours', sixes: 'sixes', inningsSixes: 'sixes',
};

/** Group a facts object's numbers by what they count (walks nested objects and arrays). */
export function unitsIn(value: unknown, out: Units = { runs: [], balls: [], wickets: [], overs: [], fours: [], sixes: [] }): Units {
  if (Array.isArray(value)) value.forEach((v) => unitsIn(v, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const unit = UNIT_OF_KEY[k];
      if (unit && v !== null && v !== '' && Number.isFinite(Number(v))) out[unit].push(Number(v));
      else unitsIn(v, out);
    }
  }
  return out;
}

/** "twenty-one runs from nine balls" -> "21 runs from 9 balls", so claims can be read with one regex. */
function digitise(text: string): string {
  const tens = Object.keys(TENS).join('|');
  const units = Object.keys(UNITS).join('|');
  return text
    .toLowerCase()
    .replace(new RegExp(`\\b(${tens})[- ](${units})\\b`, 'g'), (_, t: string, u: string) => String(TENS[t] + UNITS[u]))
    .replace(new RegExp(`\\b(${tens}|${units})\\b`, 'g'), (w) => String(TENS[w] ?? UNITS[w]));
}

/** Check numbers that say what they count: "21 off 9", "3/34", "4 wickets". Returns the first wrong claim. */
function wrongClaim(text: string, u: Units): string | null {
  const t = digitise(text);
  const is = (unit: Unit, n: string) => u[unit].includes(Number(n));
  for (const [claim, a, b, overs] of t.matchAll(/\b(\d+)(?: runs?)? (?:off|from|in) (?:just |only )?(\d+(?:\.\d+)?)( overs?)?\b/g)) {
    if (!is('runs', a) || !is(overs ? 'overs' : 'balls', b)) return claim;
  }
  // Team score (runs/wickets) or bowling figures (wickets/runs).
  for (const [claim, a, b] of t.matchAll(/\b(\d+)(?:\/| for )(\d+)\b/g)) {
    if (!(is('runs', a) && is('wickets', b)) && !(is('wickets', a) && is('runs', b))) return claim;
  }
  for (const [claim, n, word] of t.matchAll(/\b(\d+(?:\.\d+)?) (runs?|balls?|wickets?|overs?|fours|sixes)\b/g)) {
    const unit = (word.endsWith('s') ? word : `${word}s`) as Unit;
    if (!is(unit, n)) return claim;
  }
  return null;
}

/** Comparisons with anything outside this match can't be checked, so they are never allowed. */
const OUTSIDE_CLAIM = /\b(records?|career|season|history|historic|personal best|all[- ]time|of the tournament)\b/i;

/** Commentary sees one ball, so a line can't know what came before or after it. */
const OTHER_BALLS = /\b(off the mark|another|once more|in a row|back[- ]to[- ]back|consecutive|(begins?|starts?|opens?|ends?|finish(es)?|completes?) .*\b(spell|over|innings)|(starts?|begins?|opens?|ends?|finish(es)?) with)\b/i;

export function groundingGuard(text: string, facts: GuardFacts, mode: 'ball' | 'facts'): GuardResult {
  if (!text || !text.trim()) return { ok: false, reason: 'empty' };
  if (text.length > 600) return { ok: false, reason: 'too long' };
  if (/https?:\/\/|<[a-z]|\bwww\.|\b[a-z0-9-]+\.(com|net|org|io|in|ai|co|xyz|ly|gg|me|app|dev|link|site|top)\b/i.test(text)) {
    return { ok: false, reason: 'link or markup' };
  }
  if (checkBlocklist(text).blocked) return { ok: false, reason: 'abusive language' };

  for (const n of extractNumbers(text)) {
    if (!numberAllowed(n, facts.numbers)) return { ok: false, reason: `number ${n} not in facts` };
  }
  const wrong = wrongClaim(text, facts.units);
  if (wrong) return { ok: false, reason: `"${wrong}" doesn't match the facts` };
  if (OUTSIDE_CLAIM.test(text)) return { ok: false, reason: 'claim about something outside this match' };

  if (mode === 'ball' && OTHER_BALLS.test(text)) return { ok: false, reason: 'mentions other balls' };

  const names = nameTokensOk(text, facts.names);
  if (!names.ok) return { ok: false, reason: `unknown name "${names.bad}"` };

  const e = facts.events;
  // "four"/"six" may also be plain numbers present in the facts (e.g. "four wickets").
  if (RE.wicket.test(text) && !e.wicket) return { ok: false, reason: 'wicket word without a wicket' };
  if (RE.six.test(text) && !e.six && !(facts.numbers.includes(6) && /\bsix\b/i.test(text) && !/\bsixes|maximum/i.test(text) && !e.four)) {
    return { ok: false, reason: 'six word without a six' };
  }
  if (RE.four.test(text) && !e.four && !(facts.numbers.includes(4) && /\bfour\b/i.test(text) && !/boundar/i.test(text))) {
    return { ok: false, reason: 'four/boundary word without a four' };
  }
  if (RE.wide.test(text) && !e.wide) return { ok: false, reason: 'wide without a wide' };
  if (RE.noball.test(text) && !e.noball) return { ok: false, reason: 'no-ball without a no-ball' };
  if (RE.freeHit.test(text) && !e.freeHit && !e.noball) return { ok: false, reason: 'free hit without a free hit' };
  if (RE.dot.test(text) && !e.dot) return { ok: false, reason: 'dot without a dot ball' };
  return { ok: true, reason: null };
}

/** Helper: collect numbers from nested facts objects (all finite numbers, plus 1-2 dp roundings). */
export function numbersIn(value: unknown, out: number[] = []): number[] {
  if (typeof value === 'number' && Number.isFinite(value)) out.push(value);
  else if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value)) out.push(Number(value));
  else if (typeof value === 'string' && /^\d+\.\d$/.test(value)) out.push(Number(value));
  else if (Array.isArray(value)) value.forEach((v) => numbersIn(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => numbersIn(v, out));
  return out;
}
