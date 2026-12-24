import { Fragment, useState } from 'react';
import type { Ball } from '@krikbuzz/shared';
import { endsOver, highlights, type FeedFilter } from '../lib/matchStats';
import { BallChip } from './BallChip';
import { OverCard } from './OverCard';

const FILTERS: Array<[FeedFilter, string]> = [
  ['all', 'All'],
  ['wickets', 'Wickets'],
  ['boundaries', 'Fours and sixes'],
];

/** Ball-by-ball commentary, newest first, with a summary card after each over and a highlights filter. */
export function Feed({ balls }: { balls: Ball[] }) {
  const [filter, setFilter] = useState<FeedFilter>('all');
  // Highlights cover the whole current game; the full feed shows the last 60 balls.
  const recent = (filter === 'all' ? balls.slice(-60) : highlights(balls, filter)).reverse();
  if (!balls.length) {
    return <p className="rounded-xl bg-stand p-4 text-haze">No balls yet. Commentary appears here the moment play starts.</p>;
  }
  return (
    <div className="space-y-2">
      <div role="group" aria-label="Filter commentary" className="flex w-fit rounded-lg bg-stand p-1 text-sm">
        {FILTERS.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)} className={`min-h-10 rounded-md px-3 ${filter === id ? 'bg-floodlight font-semibold text-night' : 'text-haze'}`}>
            {label}
          </button>
        ))}
      </div>
      {recent.length === 0 && <p className="rounded-xl bg-stand p-4 text-haze">{filter === 'wickets' ? 'No wickets yet in this game.' : 'No fours or sixes yet in this game.'}</p>}
      <ol className="divide-y divide-line overflow-hidden rounded-xl bg-stand" aria-label="Ball by ball commentary">
        {recent.map((b, i) => {
          // Newest first, so the ball bowled after this one is the previous item.
          const overEnd = filter === 'all' && endsOver(b, recent[i - 1]);
          return (
            <Fragment key={b.seq}>
              {overEnd && (
                <li>
                  <OverCard end={b} balls={balls} />
                </li>
              )}
              <li className={`flex gap-3 px-4 py-3 ${i === 0 ? 'bg-stand-2/50' : ''}`}>
                <div className="flex w-12 shrink-0 flex-col items-center gap-1">
                  <BallChip ball={b} size="sm" />
                  <span className="font-score text-sm text-haze tabular">
                    {b.over - 1}.{b.isLegal ? b.ball : b.ball - 1}
                  </span>
                </div>
                <div className="min-w-0">
                  <p className="text-sm text-haze">
                    {b.bowler} to {b.batter}
                  </p>
                  <p className="mt-0.5 leading-snug">{b.commentary ?? fallbackLine(b)}</p>
                </div>
              </li>
            </Fragment>
          );
        })}
      </ol>
    </div>
  );
}

function fallbackLine(b: Ball): string {
  if (b.isWicket && b.wicket) return `OUT! ${b.wicket.playerOut} goes, ${b.wicket.kind}.`;
  if (b.batterRuns === 6) return `SIX! ${b.batter} clears the rope.`;
  if (b.batterRuns === 4) return `FOUR! ${b.batter} finds the boundary.`;
  if (b.extras.type === 'wide') return 'Wide called.';
  if (b.extras.type === 'noball') return 'No ball! Free hit coming up.';
  if (b.runs === 0) return 'Dot ball.';
  return `${b.runs} run${b.runs === 1 ? '' : 's'}.`;
}
