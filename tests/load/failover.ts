/**
 * CI failover check against the docker compose stack:
 * find the simulator leader container, `docker kill -s KILL` it, and verify the
 * other replica keeps the ball cadence (no gap between balls >= 3 s) with no lost seq.
 */
import { execFileSync } from 'node:child_process';

const BASE = (process.env.TARGET_URL ?? 'http://localhost').replace(/\/$/, '');
// Full path (GitHub's Ubuntu runners), so a changed PATH can't run another program.
const DOCKER = '/usr/bin/docker';
const ORIGIN = process.env.ORIGIN_VERIFY;
const hdrs: Record<string, string> = ORIGIN ? { 'x-origin-verify': ORIGIN } : {};

function containerIsLeader(name: string): boolean {
  try {
    const out = execFileSync(DOCKER, [
      'exec',
      name,
      'node',
      '-e',
      "fetch('http://127.0.0.1:8080/api/status').then(r=>r.json()).then(j=>console.log(j.simulators.some(s=>s.matchId==='demo'&&s.leader)))",
    ]).toString();
    return out.trim() === 'true';
  } catch {
    return false;
  }
}

async function main() {
  await new Promise((r) => setTimeout(r, 6000));
  const leader = ['krikbuzz-app-1-1', 'krikbuzz-app-2-1'].find(containerIsLeader);
  if (!leader) throw new Error('no leader found');
  console.log(`killing leader ${leader} with SIGKILL (lock is NOT released; it must expire)`);
  const killedAt = Date.now();
  execFileSync(DOCKER, ['kill', '-s', 'KILL', leader]);
  await new Promise((r) => setTimeout(r, 15_000));
  execFileSync(DOCKER, ['start', leader]);

  // Server timestamps (ball.ts) show the cadence the simulator actually achieved.
  const res = await fetch(`${BASE}/api/matches/demo/balls?since=0&limit=5000`, { headers: hdrs });
  const all = ((await res.json()) as { balls: Array<{ seq: number; ts: number }> }).balls.filter((b) => b.ts > killedAt - 10_000);
  let maxGap = 0;
  for (let i = 1; i < all.length; i++) {
    if (all[i].seq !== all[i - 1].seq + 1) throw new Error(`seq hole between ${all[i - 1].seq} and ${all[i].seq}`);
    maxGap = Math.max(maxGap, all[i].ts - all[i - 1].ts);
  }
  console.log(`balls around failover: ${all.length}, max gap ${maxGap} ms`);
  if (all.length < 5) throw new Error('too few balls after failover');
  if (maxGap >= 3000) throw new Error(`gap ${maxGap} ms >= 3000 ms`);
  console.log('failover OK');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
