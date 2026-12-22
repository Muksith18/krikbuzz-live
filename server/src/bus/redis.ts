import { Redis } from 'ioredis';
import type { Bus, MessageHandler, RateResult } from './index';

// Compare-and-extend: only the current owner may extend the lock.
const RENEW = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;
// Compare-and-delete: only the current owner may release the lock.
const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;
// Sliding-window reservation on a sorted set (score = timestamp). Atomic, so two
// replicas can never let a 6th message through between them.
const RESERVE = `
local key, member, limit, window, now = KEYS[1], ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4])
redis.call('zremrangebyscore', key, 0, now - window)
local count = redis.call('zcard', key)
if count >= limit then
  local oldest = redis.call('zrange', key, 0, 0, 'WITHSCORES')
  return {0, tonumber(oldest[2]) + window - now}
end
redis.call('zadd', key, now, member)
redis.call('pexpire', key, window)
return {1, 0}`;

export class RedisBus implements Bus {
  readonly kind = 'redis' as const;
  private cmd: Redis;
  private sub: Redis;
  private handlers = new Map<string, MessageHandler[]>();
  private ok = false;

  constructor(url: string) {
    const opts = { maxRetriesPerRequest: 2, enableOfflineQueue: true, lazyConnect: false };
    this.cmd = new Redis(url, opts);
    this.sub = new Redis(url, opts);
    this.cmd.on('ready', () => (this.ok = true));
    this.cmd.on('end', () => (this.ok = false));
    this.cmd.on('error', (e) => {
      this.ok = false;
      console.error('[redis] error', e.message);
    });
    this.sub.on('error', (e) => console.error('[redis-sub] error', e.message));
    this.sub.on('message', (channel: string, message: string) => {
      for (const h of this.handlers.get(channel) ?? []) h(channel, message);
    });
  }

  async publish(channel: string, message: string): Promise<void> {
    await this.cmd.publish(channel, message);
  }

  async subscribe(channel: string, handler: MessageHandler): Promise<void> {
    if (!this.handlers.has(channel)) await this.sub.subscribe(channel);
    this.handlers.set(channel, [...(this.handlers.get(channel) ?? []), handler]);
  }

  async acquireLock(key: string, owner: string, ttlMs: number): Promise<boolean> {
    return (await this.cmd.set(key, owner, 'PX', ttlMs, 'NX')) === 'OK';
  }

  async renewLock(key: string, owner: string, ttlMs: number): Promise<boolean> {
    return Number(await this.cmd.eval(RENEW, 1, key, owner, ttlMs)) === 1;
  }

  async releaseLock(key: string, owner: string): Promise<void> {
    await this.cmd.eval(RELEASE, 1, key, owner);
  }

  async incr(key: string): Promise<number> {
    return this.cmd.incr(key);
  }

  async ringPush(key: string, value: string, max: number): Promise<void> {
    await this.cmd.multi().rpush(key, value).ltrim(key, -max, -1).exec();
  }

  async ringRange(key: string): Promise<string[]> {
    return this.cmd.lrange(key, 0, -1);
  }

  async rateReserve(key: string, member: string, limit: number, windowMs: number): Promise<RateResult> {
    const [ok, retry] = (await this.cmd.eval(RESERVE, 1, key, member, limit, windowMs, Date.now())) as [number, number];
    return { ok: ok === 1, retryAfterMs: Math.max(0, Number(retry)) };
  }

  async rateRelease(key: string, member: string): Promise<void> {
    await this.cmd.zrem(key, member);
  }

  async get(key: string): Promise<string | null> {
    return this.cmd.get(key);
  }

  async set(key: string, value: string, ttlMs?: number): Promise<void> {
    if (ttlMs) await this.cmd.set(key, value, 'PX', ttlMs);
    else await this.cmd.set(key, value);
  }

  async del(key: string): Promise<void> {
    await this.cmd.del(key);
  }

  healthy(): boolean {
    return this.ok;
  }

  async close(): Promise<void> {
    this.sub.disconnect();
    this.cmd.disconnect();
  }
}
