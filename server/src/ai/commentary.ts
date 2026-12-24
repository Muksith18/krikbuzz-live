/**
 * AI commentary: one line per ball, generated from that ball's data only, and
 * NEVER blocking the live feed.
 *
 * How: the simulator is deterministic (same HMAC seed + same state = same balls), so the
 * leader can work out the next BLOCK of overs in advance and ask the LLM for all its lines
 * in ONE call. One call per 10 overs instead of one per over is what makes the free tier
 * last: 400 calls a day cover about 15 hours of watched cricket instead of 90 minutes.
 * The next block is requested ~33 s before the current one runs out, so there is no gap.
 *
 * Each line is checked by groundingGuard against THAT ball's facts and cached under its seq
 * with a signature of the ball. When the ball is really bowled the cached line is used only
 * if the signature matches. If it doesn't (an admin "inject" changed the match), the rest of
 * the block is wrong too, so it is thrown away and planned again from the real state.
 * No line ready -> a line from the AI-written bank in templates.ts. The lookup is a memory
 * read, so the ball is never delayed by the LLM.
 *
 * Planned balls include overs that are still open for predictions. They go only to the LLM
 * provider and our own cache; fans get nothing about a ball until it is bowled.
 */
import type { Ball } from '@krikbuzz/shared';
import type { Bus } from '../bus';
import { newGame, nextBall, pointerAfter, type GameState } from '../cricket/game';
import { createRng } from '../sim/rng';
import { AiGateway, parseJsonReply } from './gateway';
import { groundingGuard, unitsIn, type GuardFacts } from './guard';
import { templateLine } from './templates';

export function ballFacts(b: Ball): GuardFacts {
  const [ovWhole, ovBalls] = b.score.overs.split('.').map(Number);
  const numbers = [
    b.runs, b.batterRuns, b.extras.runs, b.score.runs, b.score.wickets, b.over, b.over - 1, b.ball, b.score.legalBalls,
    b.score.runRate, ovWhole, ovBalls, Number(b.score.overs), b.score.target ?? -1, b.score.requiredRate ?? -1,
  ];
  if (b.score.target !== null) numbers.push(b.score.target - b.score.runs, 120 - b.score.legalBalls);
  const names = [b.batter, b.nonStriker, b.bowler, b.battingTeam, b.bowlingTeam];
  if (b.wicket) names.push(b.wicket.playerOut, ...(b.wicket.fielder ? [b.wicket.fielder] : []));
  return {
    numbers,
    units: unitsIn([
      { runs: b.runs }, { runs: b.batterRuns }, { runs: b.extras.runs }, { runs: b.score.runs },
      { balls: b.ball }, { balls: b.score.legalBalls },
      { wickets: b.score.wickets },
      { overs: b.over }, { overs: b.over - 1 }, { overs: b.score.overs },
      ...(b.score.target !== null ? [{ target: b.score.target, need: b.score.target - b.score.runs, ballsLeft: 120 - b.score.legalBalls }] : []),
    ]),
    names,
    events: {
      wicket: b.isWicket,
      four: b.batterRuns === 4 || (b.extras.runs === 4 && (b.extras.type === 'bye' || b.extras.type === 'legbye')),
      six: b.batterRuns === 6,
      wide: b.extras.type === 'wide',
      noball: b.extras.type === 'noball',
      dot: b.runs === 0,
      freeHit: b.freeHit || b.extras.type === 'noball',
    },
  };
}

/** Identity of a delivery's outcome (not its timestamp/score), to validate cached lines. */
export function ballSignature(b: Ball): string {
  return [b.seq, b.batter, b.bowler, b.runs, b.batterRuns, b.extras.type, b.extras.runs, b.isWicket, b.wicket?.kind, b.wicket?.playerOut].join('|');
}

const SYSTEM = `You are a lively but accurate T20 cricket commentator.
You get a JSON list of deliveries. Write ONE short line of commentary (max 18 words) per delivery.
Rules:
- Use ONLY the fields of that delivery. Never mention anything from other deliveries.
- Never invent numbers, names, records, history or stats. Players are fictional.
- Only say "wicket/out/caught/bowled" if that delivery has a wicket; "four"/"six" only if it was one.
- No hashtags, no emojis.
- Sound like live TV: excited on fours, sixes and wickets, dry or wry on dots and singles. Call players by surname.
- Don't write "X bowls to Y, no run". Start each line differently and never repeat a sentence pattern.
- Each line stands alone. Never write "another", "once more", "off the mark", "begins his spell" or "ends the over".
- Don't say where the ball went or which shot was played: that isn't in the data.
Reply with JSON only: {"lines": [{"i": 0, "t": "..."}, {"i": 1, "t": "..."}]}, one entry per delivery, where "i" is that delivery's "i".`;

/** Overs covered by one LLM call. */
export const BLOCK_OVERS = 10;
/** Ask for the next block when this many planned balls are left (15 x 2.2 s = 33 s, longer than the LLM timeout). */
const AHEAD_BALLS = 15;
const LLM_TIMEOUT_MS = 25_000;
/** Wait after a failed call or a changed ball, so neither can burn the daily quota. */
const RETRY_AFTER_MS = 30_000;
const REPLAN_AFTER_MS = 60_000;

/** Read {"lines":[{"i","t"}]}. Entry by entry, so a reply cut off by the token limit keeps its finished lines. */
function readLines(text: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const [entry] of text.matchAll(/\{[^{}]*\}/g)) {
    try {
      const { i, t } = JSON.parse(entry) as { i?: unknown; t?: unknown };
      if (typeof t === 'string' && Number.isInteger(Number(i))) out.set(Number(i), t);
    } catch {
      /* not a complete entry */
    }
  }
  if (!out.size) {
    // Some models ignore the index and send plain strings, in order.
    const plain = parseJsonReply<{ lines?: unknown[] }>(text)?.lines;
    if (Array.isArray(plain)) plain.forEach((l, i) => typeof l === 'string' && out.set(i, l));
  }
  return out;
}

export class Commentator {
  /** seq -> the AI line for that ball */
  private cache = new Map<number, { sig: string; text: string }>();
  /** seq -> signature of the ball we planned for */
  private planned = new Map<number, string>();
  /** where the next block starts: the state after the last planned ball */
  private next: { game: GameState; seq: number } | null = null;
  private busy = false;
  private waitUntil = 0;
  stats = { aiLines: 0, templateLines: 0, rejectedByGuard: 0, blockCalls: 0, replans: 0 };

  constructor(
    private ai: AiGateway,
    private bus: Bus,
    private seedSecret: string,
  ) {}

  /** Called by the simulator before inserting a ball: instant (memory/Redis read). */
  async lineFor(ball: Ball): Promise<{ text: string; ai: boolean }> {
    const sig = ballSignature(ball);
    const plannedSig = this.planned.get(ball.seq);
    if (plannedSig !== undefined && plannedSig !== sig) this.dropPlan();
    let hit = this.cache.get(ball.seq);
    if (!hit) {
      // Another replica may have planned this ball before we became the leader.
      const raw = await this.bus.get(`commentary:${ball.matchId}:${ball.seq}`).catch(() => null);
      if (raw) hit = JSON.parse(raw) as { sig: string; text: string };
    }
    if (hit && hit.sig === sig) {
      this.stats.aiLines += 1;
      return { text: hit.text, ai: true };
    }
    this.stats.templateLines += 1;
    return { text: templateLine(ball), ai: false };
  }

  /** The match no longer follows the plan: every later planned ball is wrong. */
  private dropPlan(): void {
    this.stats.replans += 1;
    this.planned.clear();
    this.cache.clear();
    this.next = null;
    this.waitUntil = Date.now() + REPLAN_AFTER_MS;
  }

  /** After every ball: plan the next block if fewer than AHEAD_BALLS planned balls are left. */
  maybePreRoll(matchId: string, after: GameState, nextSeq: number): void {
    for (const seq of this.planned.keys()) {
      if (seq >= nextSeq) break; // keys are in seq order
      this.planned.delete(seq);
      this.cache.delete(seq);
    }
    if (!this.ai.enabled || this.busy || Date.now() < this.waitUntil) return;
    if (this.next && this.next.seq < nextSeq) this.next = null; // we fell behind (nobody was watching)
    if (this.next && this.next.seq - nextSeq > AHEAD_BALLS) return;
    const from = this.next ?? { game: after, seq: nextSeq };
    this.busy = true;
    void this.planBlock(matchId, from.game, from.seq)
      .catch(() => false)
      .then((ok) => {
        this.busy = false;
        if (!ok) this.waitUntil = Math.max(this.waitUntil, Date.now() + RETRY_AFTER_MS);
      });
  }

  /** Work out the next BLOCK_OVERS overs and get their lines in one call. Returns false if the LLM failed. */
  private async planBlock(matchId: string, start: GameState, firstSeq: number): Promise<boolean> {
    // Simulate the deliveries exactly as the simulator will.
    const balls: Ball[] = [];
    let g = start;
    let overs = 0;
    for (let seq = firstSeq; overs < BLOCK_OVERS; seq++) {
      if (g.complete) g = newGame(matchId, g.gameNo + 1);
      const { ball, next } = nextBall(g, createRng(this.seedSecret, matchId, g.gameNo, seq), { matchId, seq, ts: 0 });
      balls.push(ball);
      g = next;
      if (!pointerAfter(g).overStarted) overs += 1; // that ball finished an over
    }
    const replansBefore = this.stats.replans;

    const compact = balls.map((b, i) => ({
      i,
      ov: `${b.over - 1}.${b.isLegal ? b.ball : b.ball - 1}`,
      bowler: b.bowler,
      batter: b.batter,
      runs: b.runs,
      bat: b.batterRuns,
      extra: b.extras.type ? `${b.extras.type}:${b.extras.runs}` : undefined,
      wkt: b.wicket ? { how: b.wicket.kind, out: b.wicket.playerOut, by: b.wicket.fielder ?? undefined } : undefined,
      freeHit: b.freeHit || undefined,
      score: `${b.score.runs}/${b.score.wickets}`,
      team: b.battingTeam,
    }));
    this.stats.blockCalls += 1;
    const r = await this.ai.complete({
      purpose: 'commentary',
      tier: 'fast',
      system: SYSTEM,
      user: JSON.stringify(compact),
      json: true,
      maxTokens: 80 * balls.length, // generous: a cut-off reply loses lines
      temperature: 0.8,
      timeoutMs: LLM_TIMEOUT_MS,
    });
    if (!r) return false;
    // Lines carry the delivery's index, so one skipped line can't shift all the others.
    const byIndex = readLines(r.text);
    if (!byIndex.size) return false;
    // The match changed while the LLM was writing: these lines are for balls that won't happen.
    if (this.stats.replans !== replansBefore) return true;

    this.next = { game: g, seq: firstSeq + balls.length };
    for (const b of balls) this.planned.set(b.seq, ballSignature(b));
    for (let i = 0; i < balls.length; i++) {
      const text = (byIndex.get(i) ?? '').trim();
      const verdict = groundingGuard(text, ballFacts(balls[i]), 'ball');
      this.ai.recordGuard('commentary', verdict.ok);
      if (!verdict.ok) {
        this.stats.rejectedByGuard += 1;
        continue;
      }
      const entry = { sig: ballSignature(balls[i]), text };
      this.cache.set(balls[i].seq, entry);
      await this.bus.set(`commentary:${matchId}:${balls[i].seq}`, JSON.stringify(entry), 10 * 60_000).catch(() => {});
    }
    return true;
  }
}
