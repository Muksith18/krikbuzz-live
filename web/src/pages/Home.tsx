import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { MatchSummary } from '@krikbuzz/shared';
import { api, ApiError } from '../lib/api';
import { EmptyState, ErrorState, Skeleton } from '../components/States';

export function Home() {
  const [matches, setMatches] = useState<MatchSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setError(null);
    api<{ matches: MatchSummary[] }>('/api/matches')
      .then((r) => setMatches(r.matches))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load matches.'));
  }, [attempt]);

  return (
    <div className="space-y-5">
      <h1 className="font-score text-4xl font-bold leading-tight sm:text-5xl">Every ball, the moment it&apos;s bowled</h1>
      <p className="max-w-prose text-haze">
        Follow the live match, call the runs before each over, argue with other fans, and ask the match anything it can answer from its own
        data.
      </p>
      {error && <ErrorState message={error} onRetry={() => setAttempt((a) => a + 1)} />}
      {!matches && !error && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Skeleton className="h-36" />
          <Skeleton className="h-36" />
        </div>
      )}
      {matches && matches.length === 0 && <EmptyState title="No matches right now">Check back soon.</EmptyState>}
      {matches && (
        <ul className="grid gap-3 sm:grid-cols-2">
          {matches.map((m) => (
            <li key={m.id}>
              <Link to={`/match/${m.id}`} className="block h-full rounded-2xl bg-stand p-4 hover:bg-stand-2">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-score text-xl font-semibold">{m.title}</h2>
                  {m.isLive ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-leather px-2 py-0.5 text-sm font-semibold text-white">
                      <span aria-hidden="true" className="live-dot h-2 w-2 rounded-full bg-white" />
                      Live
                    </span>
                  ) : (
                    <span className="rounded-full bg-stand-2 px-2 py-0.5 text-sm text-haze">Not started</span>
                  )}
                </div>
                {m.score && m.battingTeam ? (
                  <p className="mt-3 font-score text-3xl font-bold tabular">
                    {m.battingTeam} {m.score.runs}/{m.score.wickets}
                    <span className="ml-2 text-lg font-medium text-haze">({m.score.overs} ov)</span>
                  </p>
                ) : (
                  <p className="mt-3 text-haze">{m.isLive ? 'Between games, the next one starts in seconds.' : 'No balls bowled yet.'}</p>
                )}
                {m.predictionWindow && <p className="mt-2 text-sm text-turf-ink">Predictions open for over {m.predictionWindow.over}</p>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
