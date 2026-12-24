import type { Ball, MatchSummary } from '@krikbuzz/shared';
import { creaseFigures } from '../lib/crease';
import { BallChip } from './BallChip';

/**
 * The signature element: a TV-style scorebug with the six-slot "this over" tracker.
 * Everything else on the page stays quiet so this reads first.
 */
export function Scorebug({ summary, balls }: { summary: MatchSummary; balls: Ball[] }) {
  const last = balls[balls.length - 1];
  const score = last?.score ?? summary.score;
  if (!score || !last) {
    return (
      <section aria-label="Scoreboard" className="rounded-2xl bg-stand p-5">
        <p className="font-score text-2xl font-semibold">{summary.title}</p>
        <p className="mt-1 text-haze">The first ball hasn&apos;t been bowled yet. The scoreboard fills in as soon as play starts.</p>
      </section>
    );
  }
  const crease = creaseFigures(balls)!;
  const thisOver = balls.filter((b) => b.gameNo === last.gameNo && b.innings === last.innings && b.over === last.over);
  const legalInOver = thisOver.filter((b) => b.isLegal).length;
  const emptySlots = Math.max(0, 6 - legalInOver);
  const chasing = last.innings === 2 && score.target !== null;
  const needed = chasing ? Math.max(0, score.target! - score.runs) : 0;
  const ballsLeft = 120 - score.legalBalls;

  return (
    <section aria-label="Scoreboard" className="overflow-hidden rounded-2xl bg-stand">
      <div className="flex items-stretch">
        <div className="flex w-2 shrink-0 bg-turf" aria-hidden="true" />
        <div className="min-w-0 flex-1 p-3 sm:p-5">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-score text-xl font-semibold leading-tight sm:text-2xl">{last.battingTeam}</h2>
            <span className="text-sm text-haze">
              {last.innings === 1 ? '1st innings' : '2nd innings'}, game {last.gameNo}
            </span>
          </div>
          <p className="mt-1 flex items-baseline gap-3">
            <span className="font-score text-5xl font-bold leading-none tabular sm:text-7xl" aria-label={`${score.runs} for ${score.wickets}`}>
              {score.runs}
              <span className="text-haze">/</span>
              {score.wickets}
            </span>
            <span className="font-score text-2xl text-haze tabular" aria-label={`${score.overs} overs`}>
              {score.overs} <span className="text-base">ov</span>
            </span>
          </p>
          <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <div className="flex gap-1.5">
              <dt className="text-haze">Run rate</dt>
              <dd className="font-semibold tabular">{score.runRate.toFixed(2)}</dd>
            </div>
            {chasing && (
              <>
                <div className="flex gap-1.5">
                  <dt className="text-haze">Target</dt>
                  <dd className="font-semibold tabular">{score.target}</dd>
                </div>
                <div className="flex gap-1.5">
                  <dt className="text-haze">Required rate</dt>
                  <dd className="font-semibold tabular">{score.requiredRate?.toFixed(2) ?? '—'}</dd>
                </div>
              </>
            )}
            <div className="flex gap-1.5">
              <dt className="text-haze">Bowling</dt>
              <dd className="font-semibold">{last.bowlingTeam}</dd>
            </div>
          </dl>
          {chasing && needed > 0 && ballsLeft > 0 && (
            <p className="mt-2 font-score text-lg text-rope">
              Need {needed} from {ballsLeft} ball{ballsLeft === 1 ? '' : 's'}
            </p>
          )}
        </div>
      </div>
      <div className="border-t border-line bg-stand-2/60 px-3 py-2.5 sm:px-5 sm:py-3">
        <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-sm tabular">
          {crease.batters.map((b) => (
            <div key={b.name} className="contents">
              <dt className="min-w-0 truncate font-semibold">
                <span className="sr-only">Batter </span>
                {b.name}
              </dt>
              <dd className="text-right">
                <span className="font-semibold">{b.runs}</span> <span className="text-haze">({b.balls})</span>
              </dd>
            </div>
          ))}
          {last.isWicket && score.wickets < 10 && <dt className="col-span-2 text-haze">New batter coming in</dt>}
          <dt className="min-w-0 truncate text-haze">
            Bowling: <span className="font-semibold text-floodlight">{crease.bowler.name}</span>
          </dt>
          <dd className="text-right">
            <span className="font-semibold">
              {crease.bowler.wickets}/{crease.bowler.runs}
            </span>{' '}
            <span className="text-haze">({crease.bowler.overs})</span>
          </dd>
        </dl>
        <h3 className="mt-2 text-sm text-haze">This over (over {last.over})</h3>
        <ol className="mt-2 flex flex-wrap items-center gap-2" aria-label={`This over: ${thisOver.length} deliveries`}>
          {thisOver.map((b) => (
            <li key={b.seq}>
              <BallChip ball={b} fresh={b.seq === last.seq} />
            </li>
          ))}
          {Array.from({ length: emptySlots }, (_, i) => (
            <li key={`empty-${i}`} aria-hidden="true" className="h-10 w-10 rounded-full border border-dashed border-line" />
          ))}
        </ol>
      </div>
    </section>
  );
}
