/**
 * Deterministic fallback commentary. Built only from the ball's own fields, so it
 * is always correct. Variety comes from picking a phrase by seq (stable, no RNG).
 */
import type { Ball } from '@krikbuzz/shared';

const pick = <T>(arr: T[], seq: number): T => arr[seq % arr.length];

export function templateLine(b: Ball): string {
  const s = b.seq;
  const surname = (n: string) => n.split(' ').slice(-1)[0];
  const bat = surname(b.batter);
  const bowl = surname(b.bowler);
  const score = `${b.score.runs}/${b.score.wickets}`;
  if (b.isWicket && b.wicket) {
    const out = surname(b.wicket.playerOut);
    const f = b.wicket.fielder ? surname(b.wicket.fielder) : null;
    switch (b.wicket.kind) {
      case 'bowled':
        return pick([`Bowled him! ${bowl} crashes into the stumps and ${out} has to go.`, `Timber! ${out} is bowled by ${bowl}.`], s);
      case 'caught':
        return f === bowl
          ? `Caught and bowled! ${bowl} takes a sharp return catch to remove ${out}.`
          : pick([`Caught! ${out} picks out ${f} and ${bowl} has a wicket.`, `Gone! ${out} finds ${f}, who makes no mistake.`], s);
      case 'lbw':
        return `Trapped in front! ${out} is lbw to ${bowl}.`;
      case 'stumped':
        return `Stumped! ${out} is out of the crease and ${f} whips the bails off.`;
      case 'run out':
        return `Run out! A mix-up and ${out} is short of the crease${f ? ` after ${f}'s throw` : ''}.`;
    }
  }
  if (b.extras.type === 'wide') return b.extras.runs > 1 ? `Wide, and it runs away for ${b.extras.runs} extras.` : pick([`Wide down the leg side from ${bowl}.`, `Too wide, ${bowl} has to bowl that again.`], s);
  if (b.extras.type === 'noball') return `No ball from ${bowl}${b.batterRuns ? `, and ${bat} takes ${b.batterRuns} off it` : ''}. Free hit coming up.`;
  if (b.extras.type === 'legbye' || b.extras.type === 'bye') return `${b.extras.runs} ${b.extras.type === 'bye' ? 'bye' : 'leg bye'}${b.extras.runs > 1 ? 's' : ''} as ${bat} is beaten.`;
  if (b.batterRuns === 6) return pick([`SIX! ${bat} launches ${bowl} into the stands.`, `That's huge! ${bat} clears the rope with ease.`, `Maximum! ${bat} goes downtown off ${bowl}.`], s);
  if (b.batterRuns === 4) return pick([`FOUR! ${bat} pierces the gap and it races away.`, `Cracking shot from ${bat}, four runs.`, `Boundary! ${bat} finds the rope off ${bowl}.`], s);
  if (b.runs === 0) return pick([`Dot ball. ${bowl} keeps ${bat} quiet.`, `Defended solidly by ${bat}.`, `Beaten! ${bowl} goes past the edge.`, `No run, good length from ${bowl}.`], s);
  if (b.runs === 1) return pick([`${bat} works it away for a single. ${score}.`, `Pushed into the gap, one run.`, `Quick single taken by ${bat}.`], s);
  if (b.runs === 2) return pick([`${bat} comes back for two.`, `Driven into the gap, they run two.`], s);
  return `${bat} runs ${b.runs}. ${score}.`;
}
