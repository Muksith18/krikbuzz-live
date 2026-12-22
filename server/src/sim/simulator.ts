/**
 * The ball simulator for one match. Every replica runs one, but only the
 * LEADER bowls; followers just keep trying to take the lock.
 *
 * Leadership:  Redis lock `sim:leader:<match>` (PX 500 ms, renewed every 100 ms).
 *              On acquire we INCR `sim:epoch:<match>` -> our fencing token.
 * Fencing:     every ball insert does
 *                UPDATE matches SET last_seq = last_seq + 1, leader_epoch = $epoch …
 *                 WHERE id = $1 AND last_seq = $expected AND leader_epoch <= $epoch
 *              A stale leader (lower epoch) can never write, even if it wakes up late.
 * Timing:      one ball every intervalMs (2.2 s). Worst-case gap on a hard crash:
 *              2.2 s + 0.5 s lock TTL + 0.05 s poll ≈ 2.8 s (< 3 s requirement).
 */
import type { Ball } from '@krikbuzz/shared';
import type { Bus } from '../bus';
import type { Db } from '../db';
import { foldGame, newGame, nextBall, pointerAfter, type ForcedOutcome, type GameState } from '../cricket/game';
import { gameBalls, getMatchRow } from '../matches/repo';
import { createRng } from './rng';

export const LOCK_TTL_MS = 500;
const RENEW_EVERY_MS = 100;
const FOLLOWER_POLL_MS = 50;
export const RING_SIZE = 2000;

export interface BallEvent {
  ball: Ball;
  before: GameState;
  after: GameState;
}

export type AfterBallHook = (e: BallEvent) => Promise<void> | void;

export interface SimulatorDeps {
  db: Db;
  bus: Bus;
  matchId: string;
  instanceId: string;
  seedSecret: string;
  intervalMs: number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
  /** Returns the commentary line for a ball (cached AI line or template). */
  commentary?: (ball: Ball) => Promise<{ text: string; ai: boolean }>;
}

export const channelFor = (matchId: string) => `ev:${matchId}`;
export const ringKey = (matchId: string) => `ring:${matchId}`;

export class Simulator {
  readonly matchId: string;
  private leader = false;
  private epoch = 0;
  private state: GameState | null = null;
  private lastSeq = 0;
  private nextDue = 0;
  private lockTimer: NodeJS.Timeout | null = null;
  private tickTimer: NodeJS.Timeout | null = null;
  private bowling = false;
  private stopped = true;
  private hooks: AfterBallHook[] = [];
  /** Admin controls (leader-local; demo auto-resumes after a pause). */
  private pausedUntil = 0;
  private intervalMs: number;
  private speedRevert: NodeJS.Timeout | null = null;
  /** Largest gap observed between two consecutive balls (watchdog, shown on /status). */
  lastGapMs = 0;
  maxGapMs = 0;
  private lastBallAt = 0;

  constructor(private deps: SimulatorDeps) {
    this.matchId = deps.matchId;
    this.intervalMs = deps.intervalMs;
  }

  onBall(hook: AfterBallHook): void {
    this.hooks.push(hook);
  }

  isLeader(): boolean {
    return this.leader;
  }

  currentState(): GameState | null {
    return this.state;
  }

  status() {
    return {
      matchId: this.matchId,
      leader: this.leader,
      epoch: this.epoch,
      lastSeq: this.lastSeq,
      intervalMs: this.intervalMs,
      paused: this.pausedUntil > Date.now(),
      lastGapMs: this.lastGapMs,
      maxGapMs: this.maxGapMs,
    };
  }

  start(): void {
    this.stopped = false;
    void this.lockLoop();
  }

  /** Graceful shutdown: hand leadership over immediately instead of waiting for TTL. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.lockTimer) clearTimeout(this.lockTimer);
    if (this.tickTimer) clearTimeout(this.tickTimer);
    if (this.leader) {
      this.leader = false;
      await this.deps.bus.releaseLock(this.lockKey(), this.deps.instanceId).catch(() => {});
    }
  }

  /** Test hook: simulate `kill -9`: timers stop, the lock is NOT released (it must expire). */
  kill(): void {
    this.stopped = true;
    if (this.lockTimer) clearTimeout(this.lockTimer);
    if (this.tickTimer) clearTimeout(this.tickTimer);
  }

  /** Test hook: a "zombie" leader that wakes up after a pause and still believes it leads. */
  forceLeaderForTest(): void {
    this.leader = true;
  }

  private lockKey() {
    return `sim:leader:${this.matchId}`;
  }

  private async lockLoop(): Promise<void> {
    if (this.stopped) return;
    const { bus, instanceId } = this.deps;
    try {
      if (this.leader) {
        const still = await bus.renewLock(this.lockKey(), instanceId, LOCK_TTL_MS);
        if (!still) this.stepDown('lock lost');
      } else if (await bus.acquireLock(this.lockKey(), instanceId, LOCK_TTL_MS)) {
        await this.becomeLeader();
      }
    } catch (err) {
      // Redis unreachable: we cannot prove leadership, so we must not bowl.
      if (this.leader) this.stepDown(`lock error: ${(err as Error).message}`);
    }
    if (!this.stopped) {
      this.lockTimer = setTimeout(() => void this.lockLoop(), this.leader ? RENEW_EVERY_MS : FOLLOWER_POLL_MS);
    }
  }

  private async becomeLeader(): Promise<void> {
    const epochKey = `sim:epoch:${this.matchId}`;
    this.epoch = await this.deps.bus.incr(epochKey);
    await this.loadState();
    // If Redis lost its data (restart without persistence), the counter restarts
    // below the epoch already recorded in Postgres. We hold the lock, so it is
    // safe to jump past it; otherwise our own writes would be fenced forever.
    const row = await getMatchRow(this.deps.db, this.matchId);
    if (row && this.epoch <= row.leader_epoch) {
      this.epoch = row.leader_epoch + 1;
      await this.deps.bus.set(epochKey, String(this.epoch));
    }
    this.leader = true;
    this.deps.log?.('became simulator leader', { matchId: this.matchId, epoch: this.epoch, lastSeq: this.lastSeq });
    this.schedule();
  }

  private stepDown(reason: string): void {
    if (!this.leader) return;
    this.leader = false;
    if (this.tickTimer) clearTimeout(this.tickTimer);
    this.deps.log?.('stepped down as simulator leader', { matchId: this.matchId, reason });
  }

  /** Rebuild the in-memory game by folding the current game's balls from Postgres. */
  async loadState(): Promise<void> {
    const row = await getMatchRow(this.deps.db, this.matchId);
    if (!row) throw new Error(`match ${this.matchId} not seeded`);
    this.lastSeq = row.last_seq;
    const balls = await gameBalls(this.deps.db, this.matchId, row.current_game_no);
    this.state = foldGame(this.matchId, row.current_game_no, balls);
    const last = balls[balls.length - 1];
    // Resume the cadence from the last ball so a takeover never bowls early or late.
    this.lastBallAt = last?.ts ?? 0;
    this.nextDue = last ? last.ts + this.intervalMs : Date.now();
  }

  private schedule(): void {
    if (!this.leader || this.stopped) return;
    if (this.tickTimer) clearTimeout(this.tickTimer);
    const delay = Math.max(0, this.nextDue - Date.now());
    this.tickTimer = setTimeout(() => void this.tick(), delay);
  }

  private async tick(): Promise<void> {
    if (!this.leader || this.stopped) return;
    if (this.pausedUntil > Date.now()) {
      this.nextDue = this.pausedUntil;
      return this.schedule();
    }
    await this.bowl();
    // Fixed cadence: next = previous due + interval (no drift from DB latency).
    this.nextDue += this.intervalMs;
    if (this.nextDue < Date.now() - this.intervalMs) this.nextDue = Date.now(); // after a long stall, don't burst
    this.schedule();
  }

  /** Generate, persist (fenced), publish one delivery. Returns the ball or null. */
  async bowl(force?: ForcedOutcome): Promise<Ball | null> {
    if (this.bowling || !this.leader) return null;
    this.bowling = true;
    try {
      const { db, bus } = this.deps;
      let game = this.state ?? newGame(this.matchId, 1);
      if (game.complete) game = newGame(this.matchId, game.gameNo + 1);
      const seq = this.lastSeq + 1;
      const rng = createRng(this.deps.seedSecret, this.matchId, game.gameNo, seq);
      const { ball, next } = nextBall(game, rng, { matchId: this.matchId, seq, ts: Date.now(), force });
      // Commentary is a cache lookup (pre-generated per over), capped at 50 ms: it can never delay the ball.
      if (this.deps.commentary) {
        const fallback = new Promise<null>((r) => setTimeout(() => r(null), 50));
        const line = await Promise.race([this.deps.commentary(ball).catch(() => null), fallback]);
        ball.commentary = line?.text ?? null;
      }
      const ptr = pointerAfter(next);
      const isNewGame = game.startSeq === null;

      const committed = await db.tx(async (q) => {
        const upd = await q.query(
          `UPDATE matches
              SET last_seq = last_seq + 1, leader_epoch = $3,
                  current_game_no = $4, current_innings = $5, current_over = $6, over_started = $7
            WHERE id = $1 AND last_seq = $2 AND leader_epoch <= $3
          RETURNING last_seq`,
          [this.matchId, this.lastSeq, this.epoch, ptr.gameNo, ptr.innings, ptr.over, ptr.overStarted],
        );
        if (upd.length === 0) return false;
        if (isNewGame) {
          await q.query(
            `INSERT INTO games (match_id, game_no, team_a, team_b, start_seq) VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (match_id, game_no) DO NOTHING`,
            [this.matchId, game.gameNo, game.teams[0], game.teams[1], seq],
          );
        }
        await q.query(
          `INSERT INTO balls (match_id, seq, game_no, innings, over_no, data, commentary) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [this.matchId, seq, ball.gameNo, ball.innings, ball.over, JSON.stringify(ball), ball.commentary],
        );
        if (next.complete) {
          await q.query('UPDATE games SET ended_at = now(), result = $3 WHERE match_id = $1 AND game_no = $2', [
            this.matchId,
            next.gameNo,
            next.result,
          ]);
        }
        return true;
      });

      if (!committed) {
        // Someone else wrote (or our view is stale). If a newer epoch exists, step down.
        const row = await getMatchRow(db, this.matchId);
        if (row && row.leader_epoch > this.epoch) this.stepDown('fenced by newer epoch');
        else await this.loadState();
        return null;
      }

      const before = game;
      this.state = next;
      this.lastSeq = seq;
      const now = Date.now();
      if (this.lastBallAt) {
        this.lastGapMs = now - this.lastBallAt;
        this.maxGapMs = Math.max(this.maxGapMs, this.lastGapMs);
      }
      this.lastBallAt = now;

      // Ring buffer first, then publish: a replaying client reading the ring
      // after seeing this event will always find the ball.
      const json = JSON.stringify(ball);
      await bus.ringPush(ringKey(this.matchId), json, RING_SIZE).catch(() => {});
      await bus.publish(channelFor(this.matchId), json);

      for (const hook of this.hooks) {
        try {
          await hook({ ball, before, after: next });
        } catch (err) {
          this.deps.log?.('after-ball hook failed', { error: (err as Error).message });
        }
      }
      return ball;
    } finally {
      this.bowling = false;
    }
  }

  // ---- admin controls --------------------------------------------------------
  // The admin route publishes a command on `sim:control:<match>`; every replica
  // receives it but only the current leader acts on it.

  async listenForControl(): Promise<void> {
    await this.deps.bus.subscribe(`sim:control:${this.matchId}`, (_ch, raw) => {
      if (!this.leader) return;
      try {
        void this.applyControl(JSON.parse(raw) as SimControl);
      } catch {
        /* ignore malformed */
      }
    });
  }

  async applyControl(cmd: SimControl): Promise<void> {
    switch (cmd.action) {
      case 'pause':
        this.pausedUntil = Date.now() + cmd.pauseMs;
        break;
      case 'resume':
        // No-op unless actually paused; resume keeps the normal cadence (no burst).
        if (this.pausedUntil <= Date.now()) break;
        this.pausedUntil = 0;
        this.nextDue = Math.max(Date.now(), this.lastBallAt + this.intervalMs);
        this.schedule();
        break;
      case 'speed':
        this.intervalMs = cmd.intervalMs;
        if (cmd.revertAfterMs) {
          if (this.speedRevert) clearTimeout(this.speedRevert);
          this.speedRevert = setTimeout(() => (this.intervalMs = this.deps.intervalMs), cmd.revertAfterMs);
          this.speedRevert.unref();
        }
        this.nextDue = Math.min(this.nextDue, Date.now() + this.intervalMs);
        this.schedule();
        break;
      case 'step':
        await this.stepNow(cmd.count, cmd.force);
        break;
      case 'reset':
        await this.resetGame();
        break;
    }
  }

  /** Bowl `count` balls right now (the first one optionally forced), then resume the cadence. */
  async stepNow(count: number, force?: ForcedOutcome): Promise<void> {
    for (let i = 0; i < count; i++) {
      while (this.bowling) await new Promise((r) => setTimeout(r, 10));
      await this.bowl(i === 0 ? force : undefined);
    }
    this.nextDue = Date.now() + this.intervalMs;
    this.schedule();
  }

  /** Abandon the current game and start a new one. Pending predictions are voided. */
  async resetGame(): Promise<void> {
    const g = this.state;
    if (!g || !this.leader) return;
    const nextNo = g.gameNo + 1;
    await this.deps.db.tx(async (q) => {
      await q.query(
        `UPDATE matches SET current_game_no = $2, current_innings = 1, current_over = 1, over_started = FALSE
          WHERE id = $1 AND leader_epoch <= $3`,
        [this.matchId, nextNo, this.epoch],
      );
      await q.query(
        `UPDATE games SET ended_at = now(), result = 'Abandoned (reset by admin)' WHERE match_id = $1 AND game_no = $2 AND ended_at IS NULL`,
        [this.matchId, g.gameNo],
      );
      await q.query(
        `UPDATE predictions SET status = 'void', scored_at = now() WHERE match_id = $1 AND game_no = $2 AND status = 'pending'`,
        [this.matchId, g.gameNo],
      );
    });
    this.state = newGame(this.matchId, nextNo);
  }
}

export type SimControl =
  | { action: 'pause'; pauseMs: number }
  | { action: 'resume' }
  | { action: 'speed'; intervalMs: number; revertAfterMs?: number }
  | { action: 'step'; count: number; force?: ForcedOutcome }
  | { action: 'reset' };
