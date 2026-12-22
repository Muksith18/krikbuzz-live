/**
 * "Bus" = everything we need from Redis, behind one small interface:
 *   pub/sub fan-out between instances, the simulator leader lock, a ring buffer
 *   of recent balls, sliding-window rate limits, and small TTL'd values.
 *
 * Two implementations:
 *   - RedisBus:  production (2 replicas share one Redis)          -> ./redis.ts
 *   - MemoryBus: tests and single-instance local dev (no Redis)  -> ./memory.ts
 */
export type MessageHandler = (channel: string, message: string) => void;

export interface RateResult {
  ok: boolean;
  /** ms until a slot frees up (only meaningful when ok = false) */
  retryAfterMs: number;
}

export interface Bus {
  readonly kind: 'redis' | 'memory';
  publish(channel: string, message: string): Promise<void>;
  subscribe(channel: string, handler: MessageHandler): Promise<void>;

  /** SET key owner NX PX ttl */
  acquireLock(key: string, owner: string, ttlMs: number): Promise<boolean>;
  /** extend only if we still own it (compare-and-extend) */
  renewLock(key: string, owner: string, ttlMs: number): Promise<boolean>;
  /** delete only if we still own it (compare-and-delete) */
  releaseLock(key: string, owner: string): Promise<void>;
  incr(key: string): Promise<number>;

  /** Append to a capped list (keeps the newest `max` items). */
  ringPush(key: string, value: string, max: number): Promise<void>;
  ringRange(key: string): Promise<string[]>;

  /**
   * Atomically reserve one slot in a sliding window: at most `limit` members
   * per `windowMs`. Returns ok=false (and nothing is recorded) when full.
   */
  rateReserve(key: string, member: string, limit: number, windowMs: number): Promise<RateResult>;
  /** Give a reserved slot back (e.g. the message was then blocked by moderation). */
  rateRelease(key: string, member: string): Promise<void>;

  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs?: number): Promise<void>;
  del(key: string): Promise<void>;

  healthy(): boolean;
  close(): Promise<void>;
}
