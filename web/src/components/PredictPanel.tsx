import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BUCKETS, type Bucket, type MatchSummary } from '@krikbuzz/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../auth';
import type { FeedMessage } from '../hooks/useMatchFeed';

interface MyPick {
  id: string;
  innings: number;
  over: number;
  bucket: Bucket;
  points: number;
  status: 'pending' | 'scored' | 'void';
  actual: { runs: number; bucket: Bucket } | null;
}

const LABEL: Record<Bucket, string> = { '0-5': '0 to 5 runs', '6-10': '6 to 10 runs', '11+': '11 or more' };

export function PredictPanel({ matchId, summary, subscribe }: { matchId: string; summary: MatchSummary; subscribe: (fn: (m: FeedMessage) => void) => () => void }) {
  const { user } = useAuth();
  const [picks, setPicks] = useState<MyPick[]>([]);
  const [busy, setBusy] = useState<Bucket | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const w = summary.predictionWindow;

  const load = useCallback(() => {
    if (!user) return;
    api<{ predictions: MyPick[] }>(`/api/matches/${matchId}/predictions/me`)
      .then((r) => setPicks(r.predictions))
      .catch(() => {});
  }, [matchId, user]);

  useEffect(load, [load, summary.gameNo]);
  useEffect(() => subscribe((m) => m.type === 'over_result' && load()), [subscribe, load]);

  if (!user) {
    return (
      <div className="rounded-xl bg-stand p-5">
        <h2 className="font-score text-2xl font-semibold">Call the next over</h2>
        <p className="mt-1 text-haze">Pick how many runs the next over will go for. 10 points for the right range, 3 if you're one range off.</p>
        <Link to="/login" state={{ from: `/match/${matchId}` }} className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-floodlight px-4 font-semibold text-night">
          Sign in to predict
        </Link>
      </div>
    );
  }

  const already = w ? picks.find((p) => p.innings === w.innings && p.over === w.over) : undefined;

  async function predict(bucket: Bucket) {
    if (!w) return;
    setBusy(bucket);
    setMsg(null);
    try {
      await api(`/api/matches/${matchId}/predictions`, { body: { innings: w.innings, over: w.over, bucket } });
      setMsg({ tone: 'ok', text: `Locked in: ${LABEL[bucket]} for over ${w.over}.` });
      load();
    } catch (err) {
      setMsg({ tone: 'err', text: err instanceof ApiError ? err.message : 'Could not save your pick.' });
    } finally {
      setBusy(null);
    }
  }

  const total = picks.reduce((s, p) => s + p.points, 0);
  return (
    <div className="space-y-4">
      <section className="rounded-xl bg-stand p-5" aria-labelledby="predict-h">
        <h2 id="predict-h" className="font-score text-2xl font-semibold">
          {w ? `Over ${w.over}${w.innings === 2 ? ' of the chase' : ''}: how many runs?` : 'Predictions reopen next game'}
        </h2>
        <p className="mt-1 text-haze">
          {w ? 'Picks lock the moment the first ball of that over is bowled. Extras count.' : 'This game is about to finish. The next one starts in a few seconds.'}
        </p>
        {w && (
          <div role="group" aria-label={`Runs in over ${w.over}`} className="mt-4 grid grid-cols-3 gap-2">
            {BUCKETS.map((b) => {
              const chosen = already?.bucket === b;
              return (
                <button
                  key={b}
                  type="button"
                  disabled={!!already || busy !== null}
                  aria-pressed={chosen}
                  onClick={() => predict(b)}
                  className={`min-h-16 rounded-xl border-2 font-score text-2xl font-bold tabular disabled:cursor-not-allowed ${
                    chosen ? 'border-rope bg-rope text-night' : 'border-line bg-stand-2 hover:border-floodlight disabled:opacity-50'
                  }`}
                >
                  {b}
                  <span className="block font-sans text-xs font-medium">{busy === b ? 'Saving…' : LABEL[b]}</span>
                </button>
              );
            })}
          </div>
        )}
        {already && <p className="mt-3 text-sm text-turf-ink">You picked {LABEL[already.bucket]} for this over. Good luck.</p>}
        {msg && (
          <p role={msg.tone === 'err' ? 'alert' : 'status'} className={`mt-3 text-sm ${msg.tone === 'err' ? 'text-leather-ink' : 'text-turf-ink'}`}>
            {msg.text}
          </p>
        )}
      </section>

      <section className="rounded-xl bg-stand p-5" aria-labelledby="picks-h">
        <div className="flex items-baseline justify-between">
          <h3 id="picks-h" className="font-score text-xl font-semibold">
            Your picks this game
          </h3>
          <span className="font-score text-xl tabular">{total} pts</span>
        </div>
        {picks.length === 0 ? (
          <p className="mt-2 text-haze">No picks yet. Call the next over above.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {picks
              .slice()
              .reverse()
              .map((p) => (
                <li key={p.id} className="flex items-center justify-between py-2 text-sm">
                  <span>
                    {p.innings === 2 ? 'Chase, ' : ''}over {p.over}: <span className="font-semibold">{p.bucket}</span>
                  </span>
                  <span className={p.status === 'scored' ? (p.points ? 'text-turf-ink' : 'text-haze') : 'text-haze'}>
                    {p.status === 'pending' ? 'Waiting' : p.status === 'void' ? 'Void (over not bowled)' : `${p.actual?.runs} runs, +${p.points}`}
                  </span>
                </li>
              ))}
          </ul>
        )}
      </section>
    </div>
  );
}
