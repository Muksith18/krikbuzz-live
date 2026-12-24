import type { Ball } from '@krikbuzz/shared';
import { keyStats } from '../lib/matchStats';

/** Partnership, last wicket and last 5 overs, under the scoreboard. */
export function KeyStats({ balls }: { balls: Ball[] }) {
  const k = keyStats(balls);
  if (!k) return null;
  const w = k.lastWicket;
  return (
    <section aria-label="Key stats" className="rounded-xl bg-stand px-3 py-2.5 sm:px-5">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm tabular sm:grid-cols-[auto_auto_1fr] sm:gap-x-8">
        <div>
          <dt className="text-haze">Partnership</dt>
          <dd className="font-semibold">
            {k.partnership.runs} <span className="font-normal text-haze">({k.partnership.balls})</span>
          </dd>
        </div>
        <div>
          <dt className="text-haze">Last 5 overs</dt>
          <dd className="font-semibold">
            {k.lastFive ? `${k.lastFive.runs} runs, ${k.lastFive.wickets} wkt${k.lastFive.wickets === 1 ? '' : 's'}` : <span className="font-normal text-haze">After over 5</span>}
          </dd>
        </div>
        <div className="col-span-2 min-w-0 sm:col-span-1">
          <dt className="text-haze">Last wicket</dt>
          <dd>
            {w ? (
              <>
                <span className="font-semibold">
                  {w.name} {w.runs}
                </span>{' '}
                <span className="text-haze">
                  ({w.balls}), {w.how}. {w.score} in {w.overs} ov
                </span>
              </>
            ) : (
              <span className="text-haze">None yet</span>
            )}
          </dd>
        </div>
      </dl>
    </section>
  );
}
