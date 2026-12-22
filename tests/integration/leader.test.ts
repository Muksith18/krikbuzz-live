/**
 * G1 / failover: two simulator instances share one DB and one bus.
 * - exactly one is leader
 * - if the leader is killed (lock NOT released), the follower takes over within
 *   interval + lock TTL, so the gap between balls stays under the 3 s rule
 * - a stale "zombie" leader is fenced by the epoch and cannot write
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryBus } from '../../server/src/bus/memory';
import { createPgliteDb, migrate, type Db } from '../../server/src/db';
import { seedMatches, ballsSince } from '../../server/src/matches/repo';
import { LOCK_TTL_MS, Simulator } from '../../server/src/sim/simulator';
import { sleep } from '../helpers';

const INTERVAL = 600;
let db: Db;
let bus: MemoryBus;

function makeSim(id: string) {
  return new Simulator({ db, bus, matchId: 'demo', instanceId: id, seedSecret: 's', intervalMs: INTERVAL });
}

beforeAll(async () => {
  db = await createPgliteDb();
  await migrate(db);
  await seedMatches(db);
  bus = new MemoryBus();
});

afterAll(async () => {
  await db.close();
});

describe('simulator leadership', () => {
  it('one leader; kill -9 of the leader -> follower takes over with a bounded gap; seq stays contiguous', async () => {
    const a = makeSim('app-1');
    const b = makeSim('app-2');
    a.start();
    await sleep(100);
    b.start();
    await sleep(INTERVAL * 3);
    expect([a.isLeader(), b.isLeader()].filter(Boolean)).toHaveLength(1);
    const leader = a.isLeader() ? a : b;
    const follower = leader === a ? b : a;

    leader.kill(); // lock is not released: the follower must wait for the TTL
    await sleep(INTERVAL * 4);
    expect(follower.isLeader()).toBe(true);

    const balls = await ballsSince(db, 'demo', 0, 1000);
    balls.forEach((x, i) => expect(x.seq).toBe(i + 1)); // no duplicate, no hole
    let maxGap = 0;
    for (let i = 1; i < balls.length; i++) maxGap = Math.max(maxGap, balls[i].ts - balls[i - 1].ts);
    // worst case = interval + lock TTL + poll + DB time
    expect(maxGap).toBeLessThan(INTERVAL + LOCK_TTL_MS + 250);
    await follower.stop();
  });

  it('a zombie leader with a stale epoch is fenced and steps down', async () => {
    const zombie = makeSim('zombie');
    const fresh = makeSim('fresh');
    zombie.start();
    await sleep(INTERVAL * 2);
    expect(zombie.isLeader()).toBe(true);
    zombie.kill(); // "GC pause"
    fresh.start();
    await sleep(INTERVAL * 3);
    expect(fresh.isLeader()).toBe(true);
    const before = (await ballsSince(db, 'demo', 0, 5000)).length;

    zombie.forceLeaderForTest(); // wakes up still believing it is the leader
    const written = await zombie.bowl();
    expect(written).toBeNull(); // the fenced UPDATE matched 0 rows
    expect(zombie.isLeader()).toBe(false);

    await sleep(INTERVAL * 2);
    const balls = await ballsSince(db, 'demo', 0, 5000);
    expect(balls.length).toBeGreaterThan(before);
    balls.forEach((x, i) => expect(x.seq).toBe(i + 1));
    await fresh.stop();
  });

  it('graceful stop hands over immediately (lock released, no TTL wait)', async () => {
    const a = makeSim('g-1');
    const b = makeSim('g-2');
    a.start();
    await sleep(INTERVAL * 2);
    b.start();
    await sleep(200);
    const leader = a.isLeader() ? a : b;
    const follower = leader === a ? b : a;
    await leader.stop();
    await sleep(150);
    expect(follower.isLeader()).toBe(true);
    await follower.stop();
  });
});
