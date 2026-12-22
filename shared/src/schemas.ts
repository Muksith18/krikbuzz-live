import { z } from 'zod';
import { BUCKETS, type Bucket } from './types';

/**
 * Input schemas. Rule: be lenient on input, exact on output.
 * - z.object() strips unknown keys (we never use .strict()), so an extra `role`
 *   in a signup body is silently ignored.
 * - Numbers are coerced from strings ("3" -> 3).
 */

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+$/, 'must be a valid email');

export const signupSchema = z.object({
  email,
  password: z.string().min(8, 'password must be at least 8 characters').max(128),
  name: z.string().trim().max(60).optional(),
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1).max(128),
});

/** Normalise "0 – 5", "11 +", "11plus" etc. to the canonical bucket ids. */
export function normaliseBucket(raw: unknown): Bucket | null {
  if (typeof raw === 'number') return bucketForRuns(raw);
  if (typeof raw !== 'string') return null;
  const s = raw.toLowerCase().replace(/[\u2012-\u2015\u2212]/g, '-').replace(/\s+/g, '').replace(/to/g, '-');
  if ((BUCKETS as readonly string[]).includes(s)) return s as Bucket;
  if (s === '11plus' || s === '11-' || s === '>10' || s === '11ormore') return '11+';
  return null;
}

export const predictionSchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(1).max(20),
  bucket: z.unknown().transform((v, ctx) => {
    const b = normaliseBucket(v);
    if (!b) {
      ctx.addIssue({ code: 'custom', message: 'bucket must be one of 0-5, 6-10, 11+' });
      return z.NEVER;
    }
    return b;
  }),
});

export const chatSchema = z.object({
  text: z
    .string()
    // strip ASCII control characters, then trim
    .transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim())
    .pipe(z.string().min(1, 'message is empty').max(280, 'message is longer than 280 characters')),
});

export const askSchema = z.object({
  question: z.string().trim().min(1, 'question is empty').max(500),
});

export const sinceSchema = z.object({
  since: z.coerce.number().int().min(0).catch(0).default(0),
  limit: z.coerce.number().int().min(1).max(5000).catch(5000).default(5000),
});

/** Runs in an over -> bucket. Extras count (runs conceded by the bowling side). */
export function bucketForRuns(runs: number): Bucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 points for the exact bucket, 3 for an adjacent bucket, else 0. */
export function predictionPoints(predicted: Bucket, actual: Bucket): number {
  const d = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  return d === 0 ? 10 : d === 1 ? 3 : 0;
}
