import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { api, ApiError } from '../lib/api';
import { ErrorState } from '../components/States';

interface ModEntry {
  id: number;
  matchId: string;
  userId: string;
  name: string | null;
  text: string;
  stage: string;
  reason: string;
  createdAt: string;
}

const ACTIONS: Array<{ label: string; body: Record<string, unknown>; hint: string }> = [
  { label: 'Bowl 1 ball now', body: { action: 'step', count: 1 }, hint: 'step' },
  { label: 'Bowl 6 balls', body: { action: 'step', count: 6 }, hint: 'step x6' },
  { label: 'Force a wicket', body: { action: 'inject', outcome: 'wicket' }, hint: 'inject' },
  { label: 'Force a six', body: { action: 'inject', outcome: 'six' }, hint: 'inject' },
  { label: 'Force a wide', body: { action: 'inject', outcome: 'wide' }, hint: 'inject' },
  { label: 'Fast (1 s/ball)', body: { action: 'speed', intervalMs: 1000 }, hint: 'reverts after 60 s' },
  { label: 'Normal speed', body: { action: 'speed', intervalMs: 2200 }, hint: 'speed' },
  { label: 'Pause', body: { action: 'pause' }, hint: 'disabled on demo' },
  { label: 'Start a new game', body: { action: 'reset' }, hint: 'disabled on demo' },
];

export function Admin() {
  const { user, ready } = useAuth();
  const [log, setLog] = useState<ModEntry[] | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ entries: ModEntry[] }>('/api/admin/moderation')
      .then((r) => setLog(r.entries))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the moderation log.'));
  }, []);
  useEffect(() => {
    if (user?.role === 'admin') load();
  }, [user, load]);

  if (!ready) return null;
  if (!user || user.role !== 'admin') {
    return (
      <div className="space-y-3">
        <h1 className="font-score text-4xl font-bold">Admin</h1>
        <p className="text-haze">This page is for match admins. The server enforces this too.</p>
        <Link to="/login" state={{ from: '/admin' }} className="underline underline-offset-4">
          Sign in as an admin
        </Link>
      </div>
    );
  }

  async function run(body: Record<string, unknown>, label: string) {
    setResult(null);
    try {
      const r = await api<{ applied?: boolean; note?: string }>('/api/matches/demo/simulate', { body });
      setResult(r.applied === false ? { ok: false, text: r.note ?? `${label} is disabled on the demo match.` } : { ok: true, text: `${label}: sent to the simulator.` });
    } catch (e) {
      setResult({ ok: false, text: e instanceof ApiError ? e.message : 'Command failed.' });
    }
  }

  async function mute(userId: string, minutes: number) {
    try {
      await api(`/api/admin/users/${userId}/mute`, { body: { minutes } });
      setResult({ ok: true, text: minutes ? `Muted for ${minutes} minutes.` : 'Unmuted.' });
    } catch (e) {
      setResult({ ok: false, text: e instanceof ApiError ? e.message : 'Could not mute.' });
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="font-score text-4xl font-bold">Admin console</h1>
      <section aria-labelledby="sim-h" className="space-y-3">
        <h2 id="sim-h" className="font-score text-2xl font-semibold">
          Demo match simulator
        </h2>
        <p className="text-sm text-haze">
          This admin login is public, so the demo stays always live: pause and reset are disabled here, speed changes revert after a minute, and forced balls are
          limited to 10 a minute.
        </p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {ACTIONS.map((a) => (
            <button key={a.label} type="button" onClick={() => run(a.body, a.label)} className="min-h-14 rounded-xl bg-stand px-3 text-left hover:bg-stand-2">
              <span className="block font-semibold">{a.label}</span>
              <span className="text-xs text-haze">{a.hint}</span>
            </button>
          ))}
        </div>
        {result && (
          <p role={result.ok ? 'status' : 'alert'} className={result.ok ? 'text-turf-ink' : 'text-leather-ink'}>
            {result.text}
          </p>
        )}
      </section>

      <section aria-labelledby="mod-h" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 id="mod-h" className="font-score text-2xl font-semibold">
            Moderation log
          </h2>
          <button type="button" onClick={load} className="min-h-11 rounded-lg px-3 text-sm hover:bg-stand">
            Refresh
          </button>
        </div>
        {error && <ErrorState message={error} onRetry={load} />}
        {log && log.length === 0 && <p className="text-haze">Nothing blocked yet.</p>}
        {log && log.length > 0 && (
          <ul className="divide-y divide-line rounded-xl bg-stand">
            {log.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <p>
                    <span className="font-semibold">{e.name ?? 'unknown'}</span>{' '}
                    <span className="text-haze">
                      blocked by {e.stage} ({e.reason}), {new Date(e.createdAt).toLocaleTimeString()}
                    </span>
                  </p>
                  <p className="break-words text-haze">“{e.text}”</p>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => mute(e.userId, 10)} className="min-h-11 rounded-lg bg-stand-2 px-3">
                    Mute 10 min
                  </button>
                  <button type="button" onClick={() => mute(e.userId, 0)} className="min-h-11 rounded-lg px-3 text-haze">
                    Unmute
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
