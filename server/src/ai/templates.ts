/**
 * The free, always-available commentary fallback: lines written by AI AHEAD OF TIME
 * (by Claude) and filled in with this ball's own names and runs.
 *
 * Why not a local LLM on the server? The t4g.medium host sustains only 20% of each CPU core
 * and also runs both replicas, Postgres and Redis. A model writing 27 lines a minute would
 * compete with the live feed for CPU. This costs nothing, adds no latency and can't run out.
 * tests/ai-evals checks every line with the same groundingGuard as live AI lines.
 */
import type { Ball } from '@krikbuzz/shared';

interface Slots {
  bat: string;
  bowl: string;
  out: string;
  /** fielder, or "the fielder" */
  f: string;
  score: string;
}
type Line = (s: Slots) => string;

const DOT: Line[] = [
  (s) => `Dot ball. ${s.bowl} keeps ${s.bat} quiet.`,
  (s) => `Defended solidly by ${s.bat}.`,
  (s) => `Beaten! ${s.bowl} goes past the edge.`,
  (s) => `No run, good length from ${s.bowl}.`,
  (s) => `${s.bat} finds the fielder. No run.`,
  (s) => `Tight from ${s.bowl}, nothing on offer there.`,
  (s) => `${s.bat} swings and misses.`,
  (s) => `Pushed back to ${s.bowl}, who fields it calmly.`,
  (s) => `${s.bowl} cramps ${s.bat} for room. No run.`,
  () => 'Straight to cover, and they stay put.',
  (s) => `Played and missed! ${s.bowl} likes that one.`,
  (s) => `${s.bat} leaves it alone and lets it go through.`,
  () => 'Into the pads, no run there.',
];
const ONE: Line[] = [
  (s) => `${s.bat} works it away for a single. ${s.score}.`,
  () => 'Pushed into the gap, one run.',
  (s) => `Quick single taken by ${s.bat}.`,
  (s) => `${s.bat} drops it softly and scampers through.`,
  () => 'Tucked off the hip for one.',
  (s) => `Down the ground from ${s.bat}, just the single.`,
  () => 'Nudged to the leg side, and they rotate the strike.',
  (s) => `${s.bat} takes the easy single on offer.`,
  () => 'Worked square, a comfortable single.',
  (s) => `A thick edge from ${s.bat} runs away for one.`,
  () => 'Good running, they steal a single.',
  (s) => `${s.bowl} is happy to give ${s.bat} just the one.`,
  (s) => `Guided behind square by ${s.bat} for a single.`,
];
const TWO: Line[] = [
  (s) => `${s.bat} comes back for two.`,
  () => 'Driven into the gap, they run two.',
  (s) => `Clipped into space by ${s.bat}, and they hurry back for the second.`,
  () => 'Sharp running turns one into two.',
  (s) => `${s.bat} threads it past the fielder and gets two.`,
  () => 'Up in the air but safe, and they pick up two.',
  (s) => `Two more to ${s.bat}. ${s.score}.`,
];
const THREE: Line[] = [
  (s) => `${s.bat} runs 3. ${s.score}.`,
  () => 'Hauled in just short of the rope, and they run three.',
  (s) => `Great chase in the deep keeps ${s.bat} to three.`,
];
const FOUR: Line[] = [
  (s) => `FOUR! ${s.bat} pierces the gap and it races away.`,
  (s) => `Cracking shot from ${s.bat}, four runs.`,
  (s) => `Boundary! ${s.bat} finds the rope off ${s.bowl}.`,
  (s) => `Too short from ${s.bowl}, and ${s.bat} pulls it for four.`,
  (s) => `Driven through the covers by ${s.bat}. FOUR!`,
  (s) => `${s.bat} leans into it and beats the field for four.`,
  (s) => `FOUR! ${s.bat} cuts hard and nobody stops it.`,
  (s) => `Pure timing from ${s.bat}, and that is a boundary.`,
  (s) => `Swept away fine by ${s.bat}. FOUR!`,
  (s) => `${s.bowl} strays in line and ${s.bat} flicks it for four.`,
  () => 'Over the infield, one bounce and over the line. FOUR!',
];
const SIX: Line[] = [
  (s) => `SIX! ${s.bat} launches ${s.bowl} into the stands.`,
  (s) => `That's huge! ${s.bat} clears the rope with ease.`,
  (s) => `Maximum! ${s.bat} goes downtown off ${s.bowl}.`,
  (s) => `SIX! ${s.bat} picks the length early and sends it miles.`,
  (s) => `Up, up and away! ${s.bat} has hit that for six.`,
  (s) => `${s.bat} dances down the track and lofts ${s.bowl} for six!`,
  (s) => `SIX! Flat, hard and into the crowd from ${s.bat}.`,
  (s) => `In the slot from ${s.bowl}, and ${s.bat} makes it a maximum.`,
  (s) => `${s.bat} swings cleanly through the line. SIX!`,
  (s) => `The fielder can only watch as ${s.bat} hits a six.`,
  (s) => `Monster hit! ${s.bat} deposits ${s.bowl} for six.`,
];
const WIDE: Line[] = [
  (s) => `Wide down the leg side from ${s.bowl}.`,
  (s) => `Too wide, ${s.bowl} has to bowl that again.`,
  (s) => `${s.bowl} loses the line, and it's called wide.`,
  (s) => `Wide! ${s.bat} lets it go and takes the extra run.`,
  (s) => `Well outside off from ${s.bowl}. Wide.`,
];
const BOWLED: Line[] = [
  (s) => `Bowled him! ${s.bowl} crashes into the stumps and ${s.out} has to go.`,
  (s) => `Timber! ${s.out} is bowled by ${s.bowl}.`,
  (s) => `Through the gate! ${s.bowl} knocks over ${s.out}.`,
  (s) => `${s.out} misses, ${s.bowl} hits. Bowled!`,
  (s) => `The stumps are a mess! ${s.bowl} gets ${s.out}.`,
];
const CAUGHT: Line[] = [
  (s) => `Caught! ${s.out} picks out ${s.f} and ${s.bowl} has a wicket.`,
  (s) => `Gone! ${s.out} finds ${s.f}, who makes no mistake.`,
  (s) => `In the air, and taken! ${s.f} removes ${s.out} off ${s.bowl}.`,
  (s) => `${s.out} goes for the big one but ${s.f} holds on.`,
  (s) => `Safe hands from ${s.f}, and ${s.out} has to walk back.`,
  (s) => `Mistimed by ${s.out}, caught by ${s.f}. ${s.bowl} strikes!`,
];
const LBW: Line[] = [
  (s) => `Trapped in front! ${s.out} is lbw to ${s.bowl}.`,
  (s) => `Up goes the finger! ${s.out} is lbw, and ${s.bowl} roars.`,
  (s) => `Plumb! ${s.bowl} pins ${s.out} on the pad.`,
];
const STUMPED: Line[] = [
  (s) => `Stumped! ${s.out} is out of the crease and ${s.f} whips the bails off.`,
  (s) => `${s.out} is beaten in the flight, and ${s.f} completes the stumping.`,
];
const RUN_OUT: Line[] = [
  (s) => `Run out! A mix-up and ${s.out} is short of the crease.`,
  (s) => `Direct trouble! ${s.f} fires it in and ${s.out} is run out.`,
  (s) => `They risk it and pay for it: ${s.out} is run out by ${s.f}.`,
];

const surname = (n: string) => n.split(' ').slice(-1)[0];

/** Picked by seq: stable for a ball (no RNG) and different for its neighbours. */
export function templateLine(b: Ball): string {
  const s: Slots = {
    bat: surname(b.batter),
    bowl: surname(b.bowler),
    out: b.wicket ? surname(b.wicket.playerOut) : '',
    f: b.wicket?.fielder ? surname(b.wicket.fielder) : 'the fielder',
    score: `${b.score.runs}/${b.score.wickets}`,
  };
  const from = (lines: Line[]) => lines[b.seq % lines.length](s);

  if (b.wicket) {
    switch (b.wicket.kind) {
      case 'bowled':
        return from(BOWLED);
      case 'caught':
        return s.f === s.bowl ? `Caught and bowled! ${s.bowl} takes a sharp return catch to remove ${s.out}.` : from(CAUGHT);
      case 'lbw':
        return from(LBW);
      case 'stumped':
        return from(STUMPED);
      case 'run out':
        return from(RUN_OUT);
    }
  }
  const extra = b.extras.type;
  if (extra === 'wide') return b.extras.runs > 1 ? `Wide, and it runs away for ${b.extras.runs} extras.` : from(WIDE);
  if (extra === 'noball') return `No ball from ${s.bowl}${b.batterRuns ? `, and ${s.bat} takes ${b.batterRuns} off it` : ''}. Free hit coming up.`;
  if (extra === 'bye' || extra === 'legbye') return `${b.extras.runs} ${extra === 'bye' ? 'bye' : 'leg bye'}${b.extras.runs > 1 ? 's' : ''} as ${s.bat} is beaten.`;
  if (b.batterRuns === 6) return from(SIX);
  if (b.batterRuns === 4) return from(FOUR);
  if (b.runs === 0) return from(DOT);
  if (b.runs === 1) return from(ONE);
  if (b.runs === 2) return from(TWO);
  return from(THREE);
}
