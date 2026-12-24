import type { Ball } from '@krikbuzz/shared';
import { creaseFigures } from '../lib/crease';
import { BallChip } from './BallChip';

/** End-of-over summary in the feed: its balls and runs, the score, both batters and the bowler. */
export function OverCard({ end, balls }: { end: Ball; balls: Ball[] }) {
  const soFar = balls.filter((b) => b.seq <= end.seq);
  const over = soFar.filter((b) => b.gameNo === end.gameNo && b.innings === end.innings && b.over === end.over);
  const crease = creaseFigures(soFar)!;
  const runs = over.reduce((sum, b) => sum + b.runs, 0);
  return (
    <div className="bg-night/60 px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-score text-lg font-semibold">
          End of over {end.over} <span className="font-medium text-haze">({runs} run{runs === 1 ? '' : 's'})</span>
        </h3>
        <p className="shrink-0 font-score text-lg font-semibold tabular">
          <span className="sr-only">{end.battingTeam} </span>
          {end.score.runs}/{end.score.wickets}
        </p>
      </div>
      <ul className="mt-2 flex flex-wrap gap-1.5" aria-label={`Balls in over ${end.over}`}>
        {over.map((b) => (
          <li key={b.seq}>
            <BallChip ball={b} size="sm" />
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap justify-between gap-x-6 gap-y-1 text-sm tabular">
        <p>
          {crease.batters.map((b, i) => (
            <span key={b.name}>
              {i > 0 && ', '}
              {b.name} <span className="font-semibold">{b.runs}</span> <span className="text-haze">({b.balls})</span>
            </span>
          ))}
        </p>
        <p>
          {crease.bowler.name}{' '}
          <span className="font-semibold">
            {crease.bowler.wickets}/{crease.bowler.runs}
          </span>{' '}
          <span className="text-haze">({crease.bowler.overs})</span>
        </p>
      </div>
    </div>
  );
}
