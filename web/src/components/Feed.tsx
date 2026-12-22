import type { Ball } from '@krikbuzz/shared';
import { BallChip } from './BallChip';

/** Ball-by-ball commentary, newest first. */
export function Feed({ balls }: { balls: Ball[] }) {
  const recent = balls.slice(-60).reverse();
  if (!recent.length) {
    return <p className="rounded-xl bg-stand p-4 text-haze">No balls yet. Commentary appears here the moment play starts.</p>;
  }
  return (
    <ol className="divide-y divide-line overflow-hidden rounded-xl bg-stand" aria-label="Ball by ball commentary">
      {recent.map((b, i) => {
        const overEnd = b.isLegal && b.ball === 6;
        return (
          <li key={b.seq} className={`flex gap-3 px-4 py-3 ${i === 0 ? 'bg-stand-2/50' : ''}`}>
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
              {overEnd && (
                <p className="mt-1 text-sm text-haze">
                  End of over {b.over}: {b.battingTeam} {b.score.runs}/{b.score.wickets}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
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
