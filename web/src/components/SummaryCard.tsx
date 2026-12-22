import { useEffect, useState } from 'react';
import type { InningsSummary } from '@krikbuzz/shared';
import { api } from '../lib/api';
import type { FeedMessage } from '../hooks/useMatchFeed';

/** G2: the latest AI innings summary (3 highlights), live when an innings ends. */
export function SummaryCard({ matchId, subscribe }: { matchId: string; subscribe: (fn: (m: FeedMessage) => void) => () => void }) {
  const [summary, setSummary] = useState<InningsSummary | null>(null);

  useEffect(() => {
    api<{ summaries: InningsSummary[] }>(`/api/matches/${matchId}/summaries`)
      .then((r) => setSummary(r.summaries[0] ?? null))
      .catch(() => {});
  }, [matchId]);
  useEffect(() => subscribe((m) => m.type === 'innings_summary' && setSummary(m.summary)), [subscribe]);

  if (!summary) return null;
  return (
    <section aria-labelledby="summary-h" className="rounded-xl border border-line bg-stand p-4">
      <h2 id="summary-h" className="text-sm text-haze">
        {summary.innings === 1 ? 'First innings' : 'Second innings'} summary, game {summary.gameNo}
        {summary.aiGenerated ? ', written by AI from the scorecard' : ''}
      </h2>
      <p className="mt-1 font-score text-xl font-semibold">{summary.headline}</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {summary.highlights.map((h) => (
          <li key={h}>{h}</li>
        ))}
      </ul>
    </section>
  );
}
