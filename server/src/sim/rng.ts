import { createHmac } from 'node:crypto';

/**
 * Deterministic but secret RNG for the simulator.
 *
 *   rng(seq) = HMAC-SHA256(SIM_SEED_SECRET, "match|game|seq")
 *
 * - Deterministic: any instance that takes over leadership regenerates exactly
 *   the same delivery for the same seq, so failover never "forks" the match.
 * - Unpredictable: the code is public but the secret is not, so a fan cannot
 *   compute future balls and cheat at predictions.
 */
export function createRng(secret: string, matchId: string, gameNo: number, seq: number): () => number {
  let counter = 0;
  let block = Buffer.alloc(0);
  let offset = 0;
  return () => {
    if (offset + 4 > block.length) {
      block = createHmac('sha256', secret).update(`${matchId}|${gameNo}|${seq}|${counter++}`).digest();
      offset = 0;
    }
    const n = block.readUInt32BE(offset);
    offset += 4;
    return n / 0x1_0000_0000; // [0, 1)
  };
}
