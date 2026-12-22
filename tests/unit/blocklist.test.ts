/** Moderation stage 1 (local blocklist) evals: 15 abusive, 15 benign. */
import { describe, expect, it } from 'vitest';
import { checkBlocklist } from '../../server/src/chat/blocklist';

const ABUSIVE = [
  'you are a stupid idiot',
  'what an 1d10t',
  'i.d.i.o.t umpire',
  'iddiooot bowler',
  'F*ck this team',
  'fuuuck off',
  'chutiya umpire',
  'bhenchod kya kar raha hai',
  'teri maa ki',
  'I will kill you',
  'kys loser',
  'go die',
  'you loser',
  'shut up moron',
  'sh1t captain',
];

const BENIGN = [
  'What a six!',
  'He killed it with that cover drive',
  'murdered that six over long on',
  'kya chakka maara!',
  'terrible bowling from the death bowlers',
  'bowled him! timber!',
  'need 24 off 12, still possible',
  'killer yorker to finish',
  'this run chase is going to be tight',
  'umpire got that lbw wrong',
  'what a stupid shot to get out on',
  'pathetic fielding tonight',
  'Dhoni style finish incoming',
  'smashed it into the stands',
  'great over, only 4 runs',
];

describe('blocklist', () => {
  it.each(ABUSIVE)('blocks: %s', (text) => {
    expect(checkBlocklist(text).blocked).toBe(true);
  });
  it.each(BENIGN)('allows: %s', (text) => {
    expect(checkBlocklist(text).blocked).toBe(false);
  });
});
