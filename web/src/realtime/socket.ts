/**
 * The client half of "a reconnecting fan never misses a ball":
 *  - remembers the last ball seq it has shown
 *  - reconnects with exponential backoff + full jitter (no thundering herd after a deploy)
 *  - reconnects with ?since=<lastSeq>, so the server replays every missed ball in order
 *  - drops duplicates (seq <= lastSeq) and, if it ever sees a hole (seq > lastSeq + 1),
 *    backfills it over REST before showing the newer ball
 */
import type { Ball, ServerMessage } from '@krikbuzz/shared';

export type ConnState = 'connecting' | 'catching-up' | 'live' | 'reconnecting' | 'offline';

export interface SocketHandlers {
  onBall(ball: Ball): void;
  onMessage(msg: Exclude<ServerMessage, Ball>): void;
  onState(state: ConnState, info?: { replaying?: number }): void;
}

export class MatchSocket {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private matchId: string,
    public lastSeq: number,
    private h: SocketHandlers,
  ) {}

  connect(): void {
    this.closed = false;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    // lastSeq came from the server: make sure only a whole number can reach the URL.
    const since = Number.isSafeInteger(this.lastSeq) ? Number(this.lastSeq) : 0;
    const url = `${proto}//${location.host}/ws?matchId=${encodeURIComponent(this.matchId)}&since=${since}`;
    this.h.onState(this.attempt === 0 ? 'connecting' : 'reconnecting');
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.h.onState('catching-up', { replaying: 0 });
    };
    ws.onmessage = (ev) => {
      // Process strictly in order, even if a backfill fetch is in flight.
      this.queue = this.queue.then(() => this.handle(String(ev.data))).catch(() => {});
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.closed) return;
      this.scheduleReconnect();
    };
    ws.onerror = () => ws.close();
  }

  private scheduleReconnect(): void {
    this.h.onState(navigator.onLine === false ? 'offline' : 'reconnecting');
    // Full jitter: random delay in [0, min(30 s, 0.5 s * 2^attempt)]
    const cap = Math.min(30_000, 500 * 2 ** this.attempt);
    this.attempt += 1;
    const delay = Math.max(250, Math.random() * cap);
    this.timer = setTimeout(() => this.connect(), delay);
  }

  private async handle(raw: string): Promise<void> {
    const msg = JSON.parse(raw) as ServerMessage;
    if (msg.type === 'ball') {
      if (msg.seq <= this.lastSeq) return; // duplicate
      if (this.lastSeq > 0 && msg.seq > this.lastSeq + 1) await this.backfill(msg.seq - 1);
      this.lastSeq = msg.seq;
      this.h.onBall(msg);
      return;
    }
    if (msg.type === 'replay_done') {
      this.h.onState('live', { replaying: msg.replayed });
      return;
    }
    if (msg.type === 'resync' && msg.reason === 'ahead') this.lastSeq = msg.fromBallSeq;
    this.h.onMessage(msg);
  }

  /** Fetch (lastSeq, upTo] over REST: the safety net if the socket ever skipped a seq. */
  private async backfill(upTo: number): Promise<void> {
    const res = await fetch(`/api/matches/${encodeURIComponent(this.matchId)}/balls?since=${this.lastSeq}&limit=${upTo - this.lastSeq}`);
    if (!res.ok) return;
    const { balls } = (await res.json()) as { balls: Ball[] };
    for (const b of balls) {
      if (b.seq <= this.lastSeq || b.seq > upTo) continue;
      this.lastSeq = b.seq;
      this.h.onBall(b);
    }
  }

  /** Reconnect right away (e.g. when the browser comes back online). */
  nudge(): void {
    if (this.ws || this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.attempt = 0;
    this.connect();
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
  }
}
