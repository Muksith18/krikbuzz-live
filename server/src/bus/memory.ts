import type { Bus, MessageHandler, RateResult } from './index';

/** In-process Bus for tests and single-instance dev. Same semantics as RedisBus. */
export class MemoryBus implements Bus {
  readonly kind = 'memory' as const;
  private handlers = new Map<string, MessageHandler[]>();
  private values = new Map<string, { value: string; expires: number | null }>();
  private lists = new Map<string, string[]>();
  private windows = new Map<string, Array<{ member: string; at: number }>>();

  async publish(channel: string, message: string): Promise<void> {
    // Deliver asynchronously, like a real broker would.
    const hs = this.handlers.get(channel) ?? [];
    queueMicrotask(() => hs.forEach((h) => h(channel, message)));
  }

  async subscribe(channel: string, handler: MessageHandler): Promise<void> {
    this.handlers.set(channel, [...(this.handlers.get(channel) ?? []), handler]);
  }

  private live(key: string): string | null {
    const v = this.values.get(key);
    if (!v) return null;
    if (v.expires !== null && v.expires <= Date.now()) {
      this.values.delete(key);
      return null;
    }
    return v.value;
  }

  async acquireLock(key: string, owner: string, ttlMs: number): Promise<boolean> {
    if (this.live(key) !== null) return false;
    this.values.set(key, { value: owner, expires: Date.now() + ttlMs });
    return true;
  }

  async renewLock(key: string, owner: string, ttlMs: number): Promise<boolean> {
    if (this.live(key) !== owner) return false;
    this.values.set(key, { value: owner, expires: Date.now() + ttlMs });
    return true;
  }

  async releaseLock(key: string, owner: string): Promise<void> {
    if (this.live(key) === owner) this.values.delete(key);
  }

  async incr(key: string): Promise<number> {
    const n = Number(this.live(key) ?? 0) + 1;
    this.values.set(key, { value: String(n), expires: null });
    return n;
  }

  async ringPush(key: string, value: string, max: number): Promise<void> {
    const l = this.lists.get(key) ?? [];
    l.push(value);
    if (l.length > max) l.splice(0, l.length - max);
    this.lists.set(key, l);
  }

  async ringRange(key: string): Promise<string[]> {
    return [...(this.lists.get(key) ?? [])];
  }

  async rateReserve(key: string, member: string, limit: number, windowMs: number): Promise<RateResult> {
    const now = Date.now();
    const w = (this.windows.get(key) ?? []).filter((e) => e.at > now - windowMs);
    if (w.length >= limit) {
      this.windows.set(key, w);
      return { ok: false, retryAfterMs: Math.max(1, w[0].at + windowMs - now) };
    }
    w.push({ member, at: now });
    this.windows.set(key, w);
    return { ok: true, retryAfterMs: 0 };
  }

  async rateRelease(key: string, member: string): Promise<void> {
    const w = this.windows.get(key);
    if (w) this.windows.set(key, w.filter((e) => e.member !== member));
  }

  async get(key: string): Promise<string | null> {
    return this.live(key);
  }

  async set(key: string, value: string, ttlMs?: number): Promise<void> {
    this.values.set(key, { value, expires: ttlMs ? Date.now() + ttlMs : null });
  }

  async del(key: string): Promise<void> {
    this.values.delete(key);
    this.lists.delete(key);
  }

  healthy(): boolean {
    return true;
  }

  async close(): Promise<void> {}
}
