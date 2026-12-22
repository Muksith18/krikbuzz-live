/**
 * WebSocket hub: fans out every event of a match to every connected fan on
 * THIS instance. Instances are connected through the Bus (Redis pub/sub), so a
 * ball bowled by the leader on app-1 reaches fans connected to app-2 as well.
 *
 * Reconnect replay (the walkthrough question):
 *   1. register the socket in "replaying" mode -> live events are BUFFERED, not lost
 *   2. read every ball with seq > since (ring buffer if contiguous, else Postgres)
 *   3. send them in order, in chunks, waiting for the socket to drain
 *   4. flush the buffer, skipping any seq already sent (dedupe)
 *   5. send `replay_done`, switch to live
 * Because we register BEFORE reading, no ball can fall between the replay and live.
 */
import type { WebSocket } from 'ws';
import type { Ball, ServerMessage } from '@krikbuzz/shared';
import type { Bus } from '../bus';
import type { Db } from '../db';
import { ballsSince, getMatchRow } from '../matches/repo';
import { channelFor, ringKey } from '../sim/simulator';

export const REPLAY_WINDOW = 2000;
const CHUNK = 200;
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

interface Client {
  ws: WebSocket;
  matchId: string;
  userId: string | null;
  replaying: boolean;
  buffer: Array<{ raw: string; seq: number | null }>;
  /** highest ball seq already sent to this client */
  lastSent: number;
  ballsOnly: boolean;
}

export interface ConnectOptions {
  matchId: string;
  since: number | null;
  ballsOnly: boolean;
  userId: string | null;
}

export class Hub {
  private clients = new Map<string, Set<Client>>();
  /** last ball seq this instance has dispatched, per match (for gap repair) */
  private lastSeq = new Map<string, number>();
  private chains = new Map<string, Promise<void>>();
  private presenceByInstance = new Map<string, { counts: Record<string, number>; at: number }>();
  private presenceTimer: NodeJS.Timeout | null = null;
  stats = { delivered: 0, gapRepairs: 0, slowClosed: 0, replays: 0 };

  constructor(
    private db: Db,
    private bus: Bus,
    private instanceId: string,
  ) {}

  async init(matchIds: string[]): Promise<void> {
    for (const id of matchIds) {
      const row = await getMatchRow(this.db, id);
      this.lastSeq.set(id, row?.last_seq ?? 0);
      this.clients.set(id, new Set());
      await this.bus.subscribe(channelFor(id), (_ch, raw) => this.enqueue(id, raw));
    }
    await this.bus.subscribe('presence', (_ch, raw) => this.onPresence(raw));
    this.presenceTimer = setInterval(() => void this.publishPresence(), 5000);
    this.presenceTimer.unref();
  }

  connections(): number {
    let n = 0;
    for (const set of this.clients.values()) n += set.size;
    return n;
  }

  hasMatch(id: string): boolean {
    return this.clients.has(id);
  }

  /** Events of one match are processed strictly in order (a promise chain per match). */
  private enqueue(matchId: string, raw: string): void {
    const prev = this.chains.get(matchId) ?? Promise.resolve();
    const next = prev.then(() => this.process(matchId, raw)).catch((err) => console.error('[hub] process failed', err));
    this.chains.set(matchId, next);
  }

  private async process(matchId: string, raw: string): Promise<void> {
    const seq = ballSeqOf(raw);
    if (seq === null) return this.dispatch(matchId, raw, null);
    const last = this.lastSeq.get(matchId) ?? 0;
    if (seq <= last) return; // duplicate (already dispatched via gap repair)
    if (seq > last + 1) {
      // A pub/sub message was lost (e.g. Redis reconnect). Fetch the hole from Postgres.
      this.stats.gapRepairs += 1;
      const missing = await ballsSince(this.db, matchId, last, seq - last - 1, seq - 1);
      for (const b of missing) this.dispatch(matchId, JSON.stringify(b), b.seq);
    }
    this.lastSeq.set(matchId, seq);
    this.dispatch(matchId, raw, seq);
  }

  /** Publish a non-ball event (chat, commentary, leaderboard…) to every instance. */
  async broadcast(matchId: string, msg: ServerMessage): Promise<void> {
    await this.bus.publish(channelFor(matchId), JSON.stringify(msg));
  }

  private dispatch(matchId: string, raw: string, seq: number | null): void {
    for (const c of this.clients.get(matchId) ?? []) {
      if (c.replaying) c.buffer.push({ raw, seq });
      else this.send(c, raw, seq);
    }
  }

  private send(c: Client, raw: string, seq: number | null): void {
    if (seq !== null) {
      if (seq <= c.lastSent) return; // never send a ball twice
      c.lastSent = seq;
    } else if (c.ballsOnly) {
      return;
    }
    if (c.ws.readyState !== c.ws.OPEN) return;
    if (!c.replaying && c.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      // Hopelessly slow client: close it; it will reconnect with ?since= and catch up.
      this.stats.slowClosed += 1;
      c.ws.close(4008, 'too slow, reconnect with since');
      return;
    }
    c.ws.send(raw);
    this.stats.delivered += 1;
  }

  async connect(ws: WebSocket, opts: ConnectOptions): Promise<void> {
    const set = this.clients.get(opts.matchId);
    if (!set) {
      ws.close(4404, 'unknown match');
      return;
    }
    const liveSeq = this.lastSeq.get(opts.matchId) ?? 0;
    const client: Client = {
      ws,
      matchId: opts.matchId,
      userId: opts.userId,
      replaying: opts.since !== null,
      buffer: [],
      lastSent: opts.since ?? liveSeq,
      ballsOnly: opts.ballsOnly,
    };
    // Step 1: register before reading history.
    set.add(client);
    ws.on('close', () => set.delete(client));
    ws.on('error', () => set.delete(client));

    if (!opts.ballsOnly) {
      ws.send(JSON.stringify({ type: 'hello', matchId: opts.matchId, instance: this.instanceId, lastBallSeq: liveSeq } satisfies ServerMessage));
    }
    if (opts.since === null) return; // live only

    this.stats.replays += 1;
    try {
      const row = await getMatchRow(this.db, opts.matchId);
      const head = row?.last_seq ?? 0;
      let from = opts.since;
      if (opts.since > head) {
        // Client is "ahead" (e.g. it kept a seq from a different deployment). Start live.
        client.lastSent = head;
        if (!opts.ballsOnly) this.sendMeta(client, { type: 'resync', matchId: opts.matchId, reason: 'ahead', fromBallSeq: head });
      } else {
        // History floor: the oldest retained ball (older games are pruned) and at most
        // REPLAY_WINDOW balls back. Anything older is announced with `resync`, never a silent gap.
        const minRow = await this.db.query<{ min: number | null }>('SELECT MIN(seq)::int AS min FROM balls WHERE match_id = $1', [opts.matchId]);
        const floor = Math.max((minRow[0]?.min ?? head + 1) - 1, head - REPLAY_WINDOW);
        if (opts.since < floor) {
          from = floor;
          client.lastSent = from;
          if (!opts.ballsOnly) this.sendMeta(client, { type: 'resync', matchId: opts.matchId, reason: 'history_window', fromBallSeq: from });
        }
      }
      // Steps 2-3: read and send the missed balls, in order.
      const missed = await this.readRange(opts.matchId, from, head);
      for (let i = 0; i < missed.length; i += CHUNK) {
        for (const b of missed.slice(i, i + CHUNK)) this.send(client, JSON.stringify(b), b.seq);
        await drained(ws);
      }
      // Step 4: flush anything that arrived meanwhile (send() dedupes by seq).
      client.replaying = false;
      const buffered = client.buffer;
      client.buffer = [];
      for (const m of buffered) this.send(client, m.raw, m.seq);
      // Step 5.
      if (!opts.ballsOnly) {
        this.sendMeta(client, { type: 'replay_done', matchId: opts.matchId, lastBallSeq: client.lastSent, replayed: missed.length });
      }
    } catch (err) {
      console.error('[hub] replay failed', err);
      ws.close(1011, 'replay failed, please reconnect');
    }
  }

  private sendMeta(c: Client, msg: ServerMessage): void {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg));
  }

  /** Ring buffer when it contiguously covers (from, to]; otherwise Postgres. */
  private async readRange(matchId: string, from: number, to: number): Promise<Ball[]> {
    if (to <= from) return [];
    try {
      const ring = (await this.bus.ringRange(ringKey(matchId))).map((s) => JSON.parse(s) as Ball);
      const slice = ring.filter((b) => b.seq > from && b.seq <= to);
      const contiguous = slice.length === to - from && slice.every((b, i) => b.seq === from + 1 + i);
      if (contiguous) return slice;
    } catch {
      /* fall through to the database */
    }
    return ballsSince(this.db, matchId, from, to - from, to);
  }

  // ---- presence: each instance publishes its own counts; everyone sums them ----

  private async publishPresence(): Promise<void> {
    const counts: Record<string, number> = {};
    for (const [id, set] of this.clients) counts[id] = set.size;
    await this.bus.publish('presence', JSON.stringify({ instance: this.instanceId, counts })).catch(() => {});
  }

  private onPresence(raw: string): void {
    try {
      const { instance, counts } = JSON.parse(raw) as { instance: string; counts: Record<string, number> };
      this.presenceByInstance.set(instance, { counts, at: Date.now() });
      // Only the message from this instance triggers a local broadcast, once per 5 s.
      if (instance !== this.instanceId) return;
      for (const id of this.clients.keys()) {
        const fans = this.totalFans(id);
        for (const c of this.clients.get(id) ?? []) {
          if (!c.replaying && !c.ballsOnly) this.sendMeta(c, { type: 'presence', matchId: id, fans });
        }
      }
    } catch {
      /* ignore malformed */
    }
  }

  totalFans(matchId: string): number {
    let n = 0;
    for (const { counts, at } of this.presenceByInstance.values()) {
      if (Date.now() - at < 15_000) n += counts[matchId] ?? 0;
    }
    return n;
  }

  instancesSeen(): Array<{ instance: string; connections: number; ageMs: number }> {
    return [...this.presenceByInstance.entries()].map(([instance, { counts, at }]) => ({
      instance,
      connections: Object.values(counts).reduce((a, b) => a + b, 0),
      ageMs: Date.now() - at,
    }));
  }

  /** Graceful shutdown: tell clients to reconnect (they will land on the other replica). */
  closeAll(): void {
    if (this.presenceTimer) clearInterval(this.presenceTimer);
    for (const set of this.clients.values()) {
      for (const c of set) c.ws.close(1012, 'server restarting, reconnect with since');
    }
  }
}

/** Fast check for a ball message without parsing the whole JSON. */
function ballSeqOf(raw: string): number | null {
  if (!raw.startsWith('{"type":"ball"')) return null;
  const m = /"seq":(\d+)/.exec(raw);
  return m ? Number(m[1]) : null;
}

/** Resolve once the socket's send buffer is small again (back-pressure during replay). */
function drained(ws: WebSocket): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (ws.readyState !== ws.OPEN || ws.bufferedAmount < 256 * 1024) resolve();
      else setTimeout(check, 10);
    };
    check();
  });
}
