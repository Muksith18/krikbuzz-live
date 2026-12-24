import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { ErrorState, Skeleton } from '../components/States';

interface StatusData {
  instance: string;
  uptimeSec: number;
  redis: { kind: string; healthy: boolean };
  db: { kind: string };
  connections: number;
  fansByMatch: Record<string, number>;
  instances: Array<{ instance: string; connections: number; ageMs: number }>;
  hub: { delivered: number; gapRepairs: number; slowClosed: number; replays: number };
  simulators: Array<{ matchId: string; leader: boolean; epoch: number; lastSeq: number; intervalMs: number; paused: boolean; lastGapMs: number; maxGapMs: number }>;
  ai: {
    enabled: boolean;
    providers: Record<string, boolean>;
    openBreakers: string[];
    stats: { calls: number; ok: number; failed: number; skippedBudget: number; skippedDaily: number };
    commentary: { aiLines: number; templateLines: number; rejectedByGuard: number; blockCalls: number; replans: number };
    ask: { asked: number; refused: number; llmPhrased: number; guardRejected: number };
  };
  memoryMb: number;
}

/** Public system status: proves the realtime + AI pipeline is healthy, live. */
export function Status() {
  const [s, setS] = useState<StatusData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    const tick = () =>
      api<StatusData>('/api/status')
        .then((d) => !stop && (setS(d), setError(null)))
        .catch(() => !stop && setError('Status is unavailable right now.'));
    void tick();
    const t = setInterval(() => void tick(), 5000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, []);

  const card = 'rounded-xl bg-stand p-4';
  return (
    <div className="space-y-4">
      <h1 className="font-score text-4xl font-bold">System status</h1>
      <p className="text-haze">Refreshes every 5 seconds. Each request is answered by one of the two app replicas.</p>
      {error && <ErrorState message={error} />}
      {!s && !error && <Skeleton className="h-64" />}
      {s && (
        <div className="grid gap-3 sm:grid-cols-2">
          <section className={card} aria-labelledby="st-rt">
            <h2 id="st-rt" className="font-score text-xl font-semibold">
              Realtime
            </h2>
            <dl className="mt-2 grid grid-cols-2 gap-y-1 text-sm tabular">
              <dt className="text-haze">Fans watching the demo</dt>
              <dd>{s.fansByMatch.demo ?? 0}</dd>
              <dt className="text-haze">Messages delivered (this replica)</dt>
              <dd>{s.hub.delivered.toLocaleString()}</dd>
              <dt className="text-haze">Reconnect replays served</dt>
              <dd>{s.hub.replays}</dd>
              <dt className="text-haze">Gaps repaired from the DB</dt>
              <dd>{s.hub.gapRepairs}</dd>
              <dt className="text-haze">Redis pub/sub</dt>
              <dd>{s.redis.kind === 'redis' ? (s.redis.healthy ? 'healthy' : 'degraded') : 'in-memory'}</dd>
            </dl>
          </section>
          <section className={card} aria-labelledby="st-inst">
            <h2 id="st-inst" className="font-score text-xl font-semibold">
              Replicas
            </h2>
            <ul className="mt-2 space-y-1 text-sm">
              {s.instances.map((i) => (
                <li key={i.instance} className="flex justify-between">
                  <span>
                    {i.instance}
                    {i.instance === s.instance && <span className="text-haze"> (answered this request)</span>}
                  </span>
                  <span className="tabular">{i.connections} sockets</span>
                </li>
              ))}
            </ul>
          </section>
          <section className={card} aria-labelledby="st-sim">
            <h2 id="st-sim" className="font-score text-xl font-semibold">
              Simulator (seen from {s.instance})
            </h2>
            <ul className="mt-2 space-y-1 text-sm tabular">
              {s.simulators.map((m) => (
                <li key={m.matchId}>
                  {m.matchId}: {m.leader ? `leader (epoch ${m.epoch}), last ball #${m.lastSeq}, largest gap ${m.maxGapMs} ms` : 'follower, ready to take over'}
                  {m.paused ? ', paused' : ''}
                </li>
              ))}
            </ul>
          </section>
          <section className={card} aria-labelledby="st-ai">
            <h2 id="st-ai" className="font-score text-xl font-semibold">
              AI (this replica)
            </h2>
            <dl className="mt-2 grid grid-cols-2 gap-y-1 text-sm tabular">
              <dt className="text-haze">Providers</dt>
              <dd>{Object.entries(s.ai.providers).filter(([, v]) => v).map(([k]) => k).join(', ') || 'templates only'}</dd>
              <dt className="text-haze">LLM calls ok / failed</dt>
              <dd>
                {s.ai.stats.ok} / {s.ai.stats.failed}
              </dd>
              <dt className="text-haze">Commentary lines: live AI / pre-written</dt>
              <dd>
                {s.ai.commentary.aiLines} / {s.ai.commentary.templateLines}
              </dd>
              <dt className="text-haze">AI lines blocked by the grounding guard</dt>
              <dd>{s.ai.commentary.rejectedByGuard + s.ai.ask.guardRejected}</dd>
              <dt className="text-haze">Questions answered / refused</dt>
              <dd>
                {s.ai.ask.asked - s.ai.ask.refused} / {s.ai.ask.refused}
              </dd>
              <dt className="text-haze">Calls skipped by the free-tier daily cap</dt>
              <dd>{s.ai.stats.skippedDaily}</dd>
              <dt className="text-haze">Open circuit breakers</dt>
              <dd>{s.ai.openBreakers.length ? s.ai.openBreakers.join(', ') : 'none'}</dd>
            </dl>
          </section>
        </div>
      )}
    </div>
  );
}
