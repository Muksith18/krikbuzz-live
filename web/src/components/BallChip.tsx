import type { Ball } from '@krikbuzz/shared';

/** Short label for one delivery: never colour alone (W, 4, 6, wd, nb, lb, b, ·). */
export function ballLabel(b: Ball): string {
  if (b.isWicket) return 'W';
  const t = b.extras.type;
  if (t === 'wide') return b.extras.runs > 1 ? `${b.extras.runs}wd` : 'wd';
  if (t === 'noball') return b.batterRuns ? `nb${b.batterRuns}` : 'nb';
  if (t === 'legbye') return `${b.extras.runs}lb`;
  if (t === 'bye') return `${b.extras.runs}b`;
  return b.runs === 0 ? '·' : String(b.runs);
}

/** Screen-reader description of a delivery. */
export function ballDescription(b: Ball): string {
  if (b.isWicket && b.wicket) return `wicket, ${b.wicket.playerOut} ${b.wicket.kind}`;
  const t = b.extras.type;
  if (t === 'wide') return `wide, ${b.extras.runs} run${b.extras.runs === 1 ? '' : 's'}`;
  if (t === 'noball') return `no ball, ${b.runs} runs`;
  if (t === 'legbye' || t === 'bye') return `${b.extras.runs} ${t === 'bye' ? 'bye' : 'leg bye'}${b.extras.runs === 1 ? '' : 's'}`;
  if (b.batterRuns === 4) return 'four';
  if (b.batterRuns === 6) return 'six';
  return b.runs === 0 ? 'dot ball' : `${b.runs} run${b.runs === 1 ? '' : 's'}`;
}

export function BallChip({ ball, fresh = false, size = 'md' }: { ball: Ball; fresh?: boolean; size?: 'sm' | 'md' }) {
  const label = ballLabel(ball);
  const tone = ball.isWicket
    ? 'bg-leather text-white'
    : ball.batterRuns === 6
      ? 'bg-rope text-night'
      : ball.batterRuns === 4
        ? 'bg-rope/85 text-night'
        : !ball.isLegal
          ? 'bg-stand-2 text-floodlight ring-1 ring-haze/60'
          : ball.runs === 0
            ? 'bg-stand-2 text-haze'
            : 'bg-floodlight text-night';
  const dims = size === 'sm' ? 'h-7 min-w-7 text-sm' : 'h-10 min-w-10 text-lg';
  return (
    <span
      className={`${dims} ${tone} ${fresh ? 'ball-land' : ''} inline-flex items-center justify-center rounded-full px-1.5 font-score font-semibold tabular`}
      title={ballDescription(ball)}
    >
      <span aria-hidden="true">{label}</span>
      <span className="sr-only">{ballDescription(ball)}</span>
    </span>
  );
}
