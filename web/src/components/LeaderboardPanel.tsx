import { useEffect, useState } from 'react';
import type { LeaderboardRow } from '@krikbuzz/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../auth';
import type { FeedMessage } from '../hooks/useMatchFeed';
import { EmptyState, ErrorState, Skeleton } from './States';

export function LeaderboardPanel({ matchId, subscribe }: { matchId: string; subscribe: (fn: (m: FeedMessage) => void) => () => void }) {
  const { user } = useAuth();
  const [scope, setScope] = useState<'all' | 'game'>('game');
  const [rows, setRows] = useState<LeaderboardRow[] | null>(null);
  const [me, setMe] = useState<LeaderboardRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    api<{ leaderboard: LeaderboardRow[]; me: LeaderboardRow | null }>(`/api/matches/${matchId}/leaderboard?scope=${scope}&limit=50`)
      .then((r) => {
        setRows(r.leaderboard);
        setMe(r.me);
        setError(null);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the leaderboard.'));
  }, [matchId, scope, tick, user]);

  // Refresh after every scored over (the server pushes `leaderboard` / `over_result`).
  useEffect(() => subscribe((m) => (m.type === 'leaderboard' || m.type === 'over_result') && setTick((t) => t + 1)), [subscribe]);

  return (
    <section aria-labelledby="lb-h" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="lb-h" className="font-score text-2xl font-semibold">
          Leaderboard
        </h2>
        <div role="group" aria-label="Leaderboard scope" className="flex rounded-lg bg-stand p-1 text-sm">
          {(['game', 'all'] as const).map((s) => (
            <button key={s} type="button" aria-pressed={scope === s} onClick={() => setScope(s)} className={`min-h-9 rounded-md px-3 ${scope === s ? 'bg-floodlight font-semibold text-night' : 'text-haze'}`}>
              {s === 'all' ? 'All games' : 'This game'}
            </button>
          ))}
        </div>
      </div>
      {error && <ErrorState message={error} onRetry={() => setTick((t) => t + 1)} />}
      {!rows && !error && <Skeleton className="h-48" />}
      {rows && rows.length === 0 && <EmptyState title="No one on the board yet">Predict the next over to get your name up here.</EmptyState>}
      {rows && rows.length > 0 && (
        <div className="overflow-x-auto rounded-xl bg-stand">
          <table className="w-full text-sm tabular">
            <caption className="sr-only">Prediction leaderboard</caption>
            <thead className="text-left text-haze">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">#</th>
                <th scope="col" className="px-3 py-2 font-medium">Fan</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Picks</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Exact</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Points</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.userId} className={r.userId === user?.id ? 'bg-rope/15' : ''} aria-current={r.userId === user?.id ? 'true' : undefined}>
                  <td className="px-3 py-2 font-score text-lg">{r.rank}</td>
                  <th scope="row" className="px-3 py-2 text-left font-semibold">
                    {r.name}
                    {r.isBot && <span className="ml-2 rounded bg-stand-2 px-1.5 py-0.5 text-xs font-medium text-haze">bot</span>}
                    {r.userId === user?.id && <span className="ml-2 text-xs text-rope">you</span>}
                  </th>
                  <td className="px-3 py-2 text-right">{r.predictions}</td>
                  <td className="px-3 py-2 text-right">{r.correct}</td>
                  <td className="px-3 py-2 text-right font-score text-lg font-semibold">{r.points}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {me && !rows?.some((r) => r.userId === me.userId) && (
        <p className="rounded-lg bg-stand p-3 text-sm">
          You are #{me.rank} with {me.points} points.
        </p>
      )}
    </section>
  );
}
