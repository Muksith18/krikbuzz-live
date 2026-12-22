/**
 * WebSocket load + reconnect test against any deployment.
 *   TARGET_URL=https://dxxxx.cloudfront.net CLIENTS=500 DURATION=30 pnpm test:load
 *
 * Measures, per ball, the fan-out latency (server publish ts -> client receive,
 * corrected for clock skew via /api/time) across all clients, checks that every
 * client got every ball in order, then drops 20% of clients for 10 s and verifies
 * that they reconnect with ?since= and replay every missed ball before live ones.
 */
import WebSocket from 'ws';

const BASE = (process.env.TARGET_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const CLIENTS = Number(process.env.CLIENTS ?? 50);
const DURATION = Number(process.env.DURATION ?? 20) * 1000;

interface Client {
  ws: WebSocket;
  seqs: number[];
  latencies: number[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function clockOffset(): Promise<number> {
  let best = { rtt: Infinity, off: 0 };
  for (let i = 0; i < 7; i++) {
    const t0 = Date.now();
    const { now } = (await (await fetch(`${BASE}/api/time`)).json()) as { now: number };
    const t1 = Date.now();
    if (t1 - t0 < best.rtt) best = { rtt: t1 - t0, off: now - (t0 + t1) / 2 };
  }
  return best.off;
}

function open(path: string, offset: number): Promise<Client> {
  return new Promise((resolve, reject) => {
    const c: Client = { ws: new WebSocket(BASE.replace(/^http/, 'ws') + path), seqs: [], latencies: [] };
    c.ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      if (m.type !== 'ball') return;
      c.seqs.push(m.seq);
      c.latencies.push(Date.now() + offset - m.ts);
    });
    c.ws.once('open', () => resolve(c));
    c.ws.once('error', reject);
  });
}

const pct = (arr: number[], p: number) => {
  const s = [...arr].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
};

async function main() {
  const offset = await clockOffset();
  console.log(`target ${BASE}, ${CLIENTS} clients, ${DURATION / 1000}s, clock offset ${Math.round(offset)} ms`);
  const t0 = Date.now();
  const clients: Client[] = [];
  for (let i = 0; i < CLIENTS; i += 50) {
    clients.push(...(await Promise.all(Array.from({ length: Math.min(50, CLIENTS - i) }, () => open('/ws?matchId=demo&types=ball', offset)))));
  }
  console.log(`connected ${clients.length} sockets in ${Date.now() - t0} ms`);
  await sleep(DURATION);

  // Every client must have the same contiguous run of seqs over the common window.
  const start = Math.max(...clients.map((c) => c.seqs[0] ?? Infinity));
  const end = Math.min(...clients.map((c) => c.seqs[c.seqs.length - 1] ?? -Infinity));
  let missing = 0;
  for (const c of clients) {
    const inWindow = c.seqs.filter((s) => s >= start && s <= end);
    if (inWindow.length !== end - start + 1) missing += end - start + 1 - inWindow.length;
    for (let i = 1; i < c.seqs.length; i++) if (c.seqs[i] !== c.seqs[i - 1] + 1) missing += 1;
  }
  const all = clients.flatMap((c) => c.latencies.slice(1));
  const within1s = all.filter((l) => l < 1000).length / all.length;
  console.log(`balls ${start}..${end} (${end - start + 1}) to every client; missing/out-of-order: ${missing}`);
  console.log(`fan-out latency: p50 ${pct(all, 50)} ms, p95 ${pct(all, 95)} ms, p99 ${pct(all, 99)} ms, max ${pct(all, 100)} ms; within 1 s: ${(within1s * 100).toFixed(2)}%`);

  // Reconnect replay: drop 20% for 10 s, reconnect with ?since=<last seen>.
  const dropped = clients.slice(0, Math.max(1, Math.floor(CLIENTS / 5)));
  const lastSeen = dropped.map((c) => c.seqs[c.seqs.length - 1]);
  dropped.forEach((c) => c.ws.close());
  await sleep(10_000);
  const back = await Promise.all(lastSeen.map((s) => open(`/ws?matchId=demo&since=${s}&types=ball`, offset)));
  await sleep(4000);
  let replayBad = 0;
  back.forEach((c, i) => {
    if (c.seqs[0] !== lastSeen[i] + 1) replayBad += 1;
    for (let j = 1; j < c.seqs.length; j++) if (c.seqs[j] !== c.seqs[j - 1] + 1) replayBad += 1;
  });
  console.log(`reconnect: ${back.length} clients replayed ${back[0]?.seqs.length ?? 0}+ balls each; gaps/out-of-order: ${replayBad}`);
  [...clients, ...back].forEach((c) => c.ws.close());
  const ok = missing === 0 && replayBad === 0 && within1s >= 0.99;
  console.log(ok ? 'RESULT: PASS' : 'RESULT: FAIL');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
