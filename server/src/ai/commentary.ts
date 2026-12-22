/**
 * AI commentary: one line per ball, generated from that ball's data only, and
 * NEVER blocking the live feed.
 *
 * How: when an over ends, the leader pre-generates the NEXT over's deliveries
 * (the simulator is deterministic: same HMAC seed + same state = same balls) and
 * asks the LLM for all its lines in ONE call (~4 calls/minute instead of ~27).
 * Each line is checked by groundingGuard against THAT ball's facts and cached
 * under its seq together with a signature of the ball. When the ball is really
 * bowled we attach the cached line only if the signature matches (an admin
 * "inject" changes the ball, so the stale line is simply ignored); otherwise
 * the deterministic template line is used. The lookup is a memory read, so the
 * ball is never delayed by the LLM.
 *
 * The pre-rolled outcomes never leave the server, so nobody can see a ball early.
 */
import type { Ball } from '@krikbuzz/shared';
import type { Bus } from '../bus';
import { newGame, nextBall, pointerAfter, type GameState } from '../cricket/game';
import { createRng } from '../sim/rng';
import { AiGateway, parseJsonReply } from './gateway';
import { groundingGuard, type GuardFacts } from './guard';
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
Reply with JSON only: {"lines": ["...", "..."]} with exactly one line per delivery, in order.`;

export class Commentator {
  private cache = new Map<number, { sig: string; text: string }>();
  private attempted = new Set<string>();
  stats = { aiLines: 0, templateLines: 0, rejectedByGuard: 0, overCalls: 0 };

  constructor(
    private ai: AiGateway,
    private bus: Bus,
    private seedSecret: string,
  ) {}

  /** Called by the simulator before inserting a ball: instant (memory/Redis read). */
  async lineFor(ball: Ball): Promise<{ text: string; ai: boolean }> {
    const sig = ballSignature(ball);
    let hit = this.cache.get(ball.seq);
    if (!hit) {
      const raw = await this.bus.get(`commentary:${ball.matchId}:${ball.seq}`).catch(() => null);
      if (raw) hit = JSON.parse(raw) as { sig: string; text: string };
    }
    this.cache.delete(ball.seq);
    if (hit && hit.sig === sig) {
      this.stats.aiLines += 1;
      return { text: hit.text, ai: true };
    }
    this.stats.templateLines += 1;
    return { text: templateLine(ball), ai: false };
  }

  /**
   * After a ball: if the next delivery starts a new over (or we have nothing cached
   * for it, e.g. right after a leader takeover), pre-generate that over's lines.
   */
  maybePreRoll(matchId: string, after: GameState, nextSeq: number): void {
    if (!this.ai.enabled) return;
    const game = after.complete ? newGame(matchId, after.gameNo + 1) : after;
    const ptr = pointerAfter(game);
    const key = `${matchId}|${ptr.gameNo}|${ptr.innings}|${ptr.over}`;
    if (this.attempted.has(key)) return;
    if (ptr.overStarted && this.cache.has(nextSeq)) return;
    this.attempted.add(key);
    if (this.attempted.size > 500) this.attempted.clear();
    void this.preRoll(matchId, game, nextSeq).catch(() => {});
  }

  private async preRoll(matchId: string, start: GameState, firstSeq: number): Promise<void> {
    // Simulate the rest of this over exactly as the simulator will.
    const balls: Ball[] = [];
    let g = start;
    const startPtr = pointerAfter(g);
    for (let seq = firstSeq; balls.length < 12; seq++) {
      const { ball, next } = nextBall(g, createRng(this.seedSecret, matchId, g.gameNo, seq), { matchId, seq, ts: 0 });
      balls.push(ball);
      g = next;
      const p = pointerAfter(g);
      if (g.complete || p.innings !== startPtr.innings || p.over !== startPtr.over) break;
    }
    if (!balls.length) return;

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
    this.stats.overCalls += 1;
    const r = await this.ai.complete({
      purpose: 'commentary',
      tier: 'fast',
      system: SYSTEM,
      user: JSON.stringify(compact),
      json: true,
      maxTokens: 60 * balls.length,
      temperature: 0.8,
      timeoutMs: 8000,
    });
    if (!r) return;
    const lines = parseJsonReply<{ lines?: unknown[] }>(r.text)?.lines;
    if (!Array.isArray(lines)) return;
    for (let i = 0; i < balls.length; i++) {
      const text = typeof lines[i] === 'string' ? (lines[i] as string).trim() : '';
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
  }
}
