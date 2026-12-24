import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { ErrorState, Skeleton } from './States';

interface Card {
  gameNo: number;
  result: string | null;
  target: number | null;
  innings: Array<{
    innings: number;
    battingTeam: string;
    bowlingTeam: string;
    score: { runs: number; wickets: number; overs: string; runRate: number };
    extras: { wide: number; noball: number; bye: number; legbye: number; total: number };
    batting: Array<{ name: string; runs: number; balls: number; fours: number; sixes: number; strikeRate: number; status: string; onStrike: boolean }>;
    bowling: Array<{ name: string; overs: string; maidens: number; runs: number; wickets: number; economy: number }>;
    fallOfWickets: Array<{ wicket: number; runs: number; overs: string; playerOut: string }>;
  }>;
}

/** Full scorecard. Refreshes when `version` changes (i.e. every new ball while visible). */
export function ScorecardView({ matchId, version }: { matchId: string; version: number }) {
  const [card, setCard] = useState<Card | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** newest version already shown for this match, so a slow, older reply can't overwrite it */
  const shown = useRef({ matchId, version: -1 });

  useEffect(() => {
    if (shown.current.matchId !== matchId) shown.current = { matchId, version: -1 };
    const isOld = () => shown.current.matchId !== matchId || version < shown.current.version;
    // Not aborted when the next ball arrives: on a slow phone network a request can take
    // longer than a ball (2.2 s), and aborting each one would mean the card never loads.
    api<Card>(`/api/matches/${encodeURIComponent(matchId)}/scorecard`)
      .then((c) => {
        if (isOld()) return;
        shown.current.version = version;
        setCard(c);
        setError(null);
        try {
          // Accepted: `c` is our own server's public scorecard, and React escapes it when it is shown.
          localStorage.setItem(`kb_scorecard_${matchId}`, JSON.stringify({ card: c, savedAt: Date.now() })); // NOSONAR
        } catch {
          /* storage full: offline copy is best-effort */
        }
      })
      .catch((err) => {
        if (isOld()) return;
        const saved = localStorage.getItem(`kb_scorecard_${matchId}`);
        if (saved && !card) setCard(JSON.parse(saved).card);
        setError(err instanceof ApiError ? err.message : 'Could not load the scorecard.');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId, version]);

  if (!card && error) return <ErrorState message={error} />;
  if (!card) return <Skeleton className="h-64" />;
  if (!card.innings.length) return <p className="rounded-xl bg-stand p-4 text-haze">The scorecard starts with the first ball.</p>;

  return (
    <div className="space-y-6">
      {error && <p className="text-sm text-rope">Showing the last saved scorecard. {error}</p>}
      {card.result && <p className="rounded-xl bg-turf/20 p-3 font-score text-xl text-turf-ink">{card.result}</p>}
      {card.innings.map((inn) => (
        <section key={inn.innings} aria-labelledby={`inn-${inn.innings}`} className="space-y-3">
          <h3 id={`inn-${inn.innings}`} className="flex items-baseline justify-between font-score text-xl font-semibold">
            <span>{inn.battingTeam}</span>
            <span className="tabular">
              {inn.score.runs}/{inn.score.wickets} <span className="text-base text-haze">({inn.score.overs} ov)</span>
            </span>
          </h3>
          <div className="overflow-x-auto rounded-xl bg-stand">
            <table className="w-full text-sm tabular">
              <caption className="sr-only">{inn.battingTeam} batting</caption>
              <thead className="text-left text-haze">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Batter</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">R</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">B</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">4s</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">6s</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">SR</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {inn.batting.map((b) => (
                  <tr key={b.name}>
                    <th scope="row" className="px-3 py-2 text-left font-normal">
                      <span className="font-semibold">
                        {b.name}
                        {b.onStrike && <span aria-label=" on strike">*</span>}
                      </span>
                      <span className="block text-xs text-haze">{b.status}</span>
                    </th>
                    <td className="px-2 py-2 text-right font-semibold">{b.runs}</td>
                    <td className="px-2 py-2 text-right">{b.balls}</td>
                    <td className="px-2 py-2 text-right">{b.fours}</td>
                    <td className="px-2 py-2 text-right">{b.sixes}</td>
                    <td className="px-3 py-2 text-right">{b.strikeRate.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="border-t border-line px-3 py-2 text-sm text-haze">
              Extras {inn.extras.total} (wd {inn.extras.wide}, nb {inn.extras.noball}, b {inn.extras.bye}, lb {inn.extras.legbye})
            </p>
          </div>
          <div className="overflow-x-auto rounded-xl bg-stand">
            <table className="w-full text-sm tabular">
              <caption className="sr-only">{inn.bowlingTeam} bowling</caption>
              <thead className="text-left text-haze">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Bowler</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">O</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">M</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">R</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">W</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Econ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {inn.bowling.map((b) => (
                  <tr key={b.name}>
                    <th scope="row" className="px-3 py-2 text-left font-semibold">{b.name}</th>
                    <td className="px-2 py-2 text-right">{b.overs}</td>
                    <td className="px-2 py-2 text-right">{b.maidens}</td>
                    <td className="px-2 py-2 text-right">{b.runs}</td>
                    <td className="px-2 py-2 text-right font-semibold">{b.wickets}</td>
                    <td className="px-3 py-2 text-right">{b.economy.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {inn.fallOfWickets.length > 0 && (
            <p className="text-sm text-haze">
              <span className="font-semibold text-floodlight">Fall of wickets: </span>
              {inn.fallOfWickets.map((f) => `${f.runs}/${f.wicket} (${f.playerOut}, ${f.overs})`).join(', ')}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}
