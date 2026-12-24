import { useState, type PointerEvent } from 'react';
import type { Ball } from '@krikbuzz/shared';
import { oversOf, type OverStat } from '../lib/matchStats';

// One drawing size for both charts; the SVG scales to its column.
const W = 360;
const H = 190;
const LEFT = 30;
const RIGHT = 8;
const TOP = 10;
const BOTTOM = 22;
const SLOT = (W - LEFT - RIGHT) / 20; // 20 overs
const COLOR = { 1: 'var(--color-innings-1)', 2: 'var(--color-innings-2)' } as const;

interface Innings {
  no: 1 | 2;
  team: string;
  overs: OverStat[];
}

const xMid = (over: number) => LEFT + (over - 0.5) * SLOT;
const yOf = (v: number, max: number) => TOP + (1 - v / max) * (H - TOP - BOTTOM);
const wkts = (n: number) => `${n} wicket${n === 1 ? '' : 's'}`;
const runs = (n: number) => `${n} run${n === 1 ? '' : 's'}`;

/** Which over the pointer is on. The whole column is the target, not just the thin mark. */
function overAt(e: PointerEvent<SVGSVGElement>): number {
  const box = e.currentTarget.getBoundingClientRect();
  const x = ((e.clientX - box.left) / box.width) * W;
  return Math.min(20, Math.max(1, Math.ceil((x - LEFT) / SLOT)));
}

function Axes({ max, step }: { max: number; step: number }) {
  const ticks = Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => i * step);
  return (
    <g className="fill-haze text-[11px]">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={LEFT} x2={W - RIGHT} y1={yOf(t, max)} y2={yOf(t, max)} stroke="var(--color-line)" strokeWidth="1" />
          <text x={LEFT - 6} y={yOf(t, max) + 4} textAnchor="end">
            {t}
          </text>
        </g>
      ))}
      {[1, 5, 10, 15, 20].map((o) => (
        <text key={o} x={xMid(o)} y={H - 6} textAnchor="middle">
          {o}
        </text>
      ))}
    </g>
  );
}

/** Runs in each over as bars, with a dot above the bar for every wicket. */
function RunsPerOver({ innings }: { innings: Innings }) {
  const [picked, setPicked] = useState<number | null>(null);
  const { overs, no, team } = innings;
  const shown = overs.find((o) => o.over === picked) ?? overs[overs.length - 1];
  const max = Math.max(20, Math.ceil(Math.max(...overs.map((o) => o.runs)) / 5) * 5 + 5); // headroom for the dots
  const bar = SLOT - 4;
  return (
    <figure className="min-w-0 rounded-xl bg-stand p-3 sm:p-4">
      <figcaption>
        <h3 className="font-score text-lg font-semibold">Runs per over</h3>
        <p className="text-sm text-haze tabular">
          {team}, over {shown.over}: <span className="font-semibold text-floodlight">{runs(shown.runs)}</span>
          {shown.wickets > 0 && `, ${wkts(shown.wickets)}`}
        </p>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Runs per over for ${team}. The table below has every value.`} className="mt-2 w-full" onPointerMove={(e) => setPicked(overAt(e))} onPointerDown={(e) => setPicked(overAt(e))} onPointerLeave={() => setPicked(null)}>
        <Axes max={max} step={max > 25 ? 10 : 5} />
        {overs.map((o) => {
          const y = yOf(o.runs, max);
          const base = yOf(0, max);
          const x = xMid(o.over) - bar / 2;
          const r = Math.min(3, base - y);
          return (
            <g key={o.over} opacity={picked === null || o.over === shown.over ? 1 : 0.45}>
              {/* rounded top, square foot on the baseline */}
              {o.runs > 0 && <path d={`M${x} ${base}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + bar - r}Q${x + bar} ${y} ${x + bar} ${y + r}V${base}Z`} fill={COLOR[no]} />}
              {Array.from({ length: o.wickets }, (_, i) => (
                <circle key={i} cx={xMid(o.over)} cy={y - 6 - i * 9} r="3.5" fill="var(--color-leather-ink)" />
              ))}
            </g>
          );
        })}
      </svg>
      <p className="flex items-center gap-1.5 text-xs text-haze">
        <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-leather-ink" /> wicket
      </p>
    </figure>
  );
}

/** Both innings' running totals on one scale, so a chase can be compared over by over. */
function RunningTotal({ all }: { all: Innings[] }) {
  const [pointer, setPointer] = useState<number | null>(null);
  const latest = all[all.length - 1].overs.at(-1)!.over;
  // Never point past the last over that has been bowled in either innings.
  const picked = pointer === null ? null : Math.min(pointer, Math.max(...all.map((i) => i.overs.length)));
  const over = picked ?? latest;
  const max = Math.max(50, Math.ceil(Math.max(...all.flatMap((i) => i.overs.map((o) => o.total))) / 50) * 50);
  return (
    <figure className="min-w-0 rounded-xl bg-stand p-3 sm:p-4">
      <figcaption>
        <h3 className="font-score text-lg font-semibold">Score by over</h3>
        <p className="flex flex-wrap gap-x-4 text-sm text-haze tabular">
          <span>After over {over}</span>
          {all.map((i) => {
            const at = i.overs.find((o) => o.over === over);
            return (
              <span key={i.no} className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="inline-block h-0.5 w-4 rounded" style={{ background: COLOR[i.no] }} />
                {i.team} <span className="font-semibold text-floodlight">{at ? at.total : '–'}</span>
              </span>
            );
          })}
        </p>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Score after each over for ${all.map((i) => i.team).join(' and ')}. The table below has every value.`} className="mt-2 w-full" onPointerMove={(e) => setPointer(overAt(e))} onPointerDown={(e) => setPointer(overAt(e))} onPointerLeave={() => setPointer(null)}>
        <Axes max={max} step={max > 150 ? 50 : 25} />
        {picked !== null && <line x1={xMid(picked)} x2={xMid(picked)} y1={TOP} y2={H - BOTTOM} stroke="var(--color-haze)" strokeWidth="1" />}
        {all.map((i) => (
          <g key={i.no}>
            <path d={`M${LEFT} ${yOf(0, max)}${i.overs.map((o) => `L${xMid(o.over)} ${yOf(o.total, max)}`).join('')}`} fill="none" stroke={COLOR[i.no]} strokeWidth="2" strokeLinejoin="round" />
            {i.overs
              .filter((o) => o.over === over)
              .map((o) => (
                <circle key={o.over} cx={xMid(o.over)} cy={yOf(o.total, max)} r="4" fill={COLOR[i.no]} stroke="var(--color-stand)" strokeWidth="2" />
              ))}
          </g>
        ))}
      </svg>
      <p className="text-xs text-haze">Tap or hover a chart to read any over.</p>
    </figure>
  );
}

export function Graphs({ balls }: { balls: Ball[] }) {
  const last = balls[balls.length - 1];
  if (!last) return null;
  const all = ([1, 2] as const)
    .map((no) => ({ no, team: balls.find((b) => b.gameNo === last.gameNo && b.innings === no)?.battingTeam ?? '', overs: oversOf(balls, last.gameNo, no) }))
    .filter((i) => i.overs.length > 0);
  const live = all[all.length - 1];
  return (
    <section aria-label="Graphs" className="space-y-2">
      <div className="grid gap-3 sm:grid-cols-2">
        <RunsPerOver innings={live} />
        <RunningTotal all={all} />
      </div>
      <details className="rounded-xl bg-stand px-3 text-sm sm:px-4">
        <summary className="flex min-h-11 cursor-pointer items-center text-haze">Show the graphs as a table</summary>
        <div className="overflow-x-auto pb-3">
          <table className="w-full tabular">
            <caption className="sr-only">Runs, wickets and score after each over</caption>
            <thead className="text-left text-haze">
              <tr>
                <th scope="col" className="py-1 pr-3 font-medium">Over</th>
                {all.map((i) => (
                  <th key={i.no} scope="col" className="py-1 pr-3 font-medium">
                    {i.team}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {Array.from({ length: Math.max(...all.map((i) => i.overs.length)) }, (_, n) => n + 1).map((n) => (
                <tr key={n}>
                  <th scope="row" className="py-1 pr-3 text-left font-normal">{n}</th>
                  {all.map((i) => {
                    const o = i.overs.find((x) => x.over === n);
                    return (
                      <td key={i.no} className="py-1 pr-3">
                        {o ? `${runs(o.runs)}${o.wickets ? `, ${wkts(o.wickets)}` : ''} (total ${o.total})` : '–'}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
