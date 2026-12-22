import { describe, expect, it } from 'vitest';
import {
  bucketForRuns,
  chatSchema,
  normaliseBucket,
  predictionPoints,
  predictionSchema,
  signupSchema,
} from '@krikbuzz/shared';

describe('prediction buckets and scoring', () => {
  it('maps runs to buckets (extras included by the caller)', () => {
    expect(bucketForRuns(0)).toBe('0-5');
    expect(bucketForRuns(5)).toBe('0-5');
    expect(bucketForRuns(6)).toBe('6-10');
    expect(bucketForRuns(10)).toBe('6-10');
    expect(bucketForRuns(11)).toBe('11+');
    expect(bucketForRuns(36)).toBe('11+');
  });

  it('scores 10 for the exact bucket, 3 for an adjacent one, 0 otherwise', () => {
    expect(predictionPoints('6-10', '6-10')).toBe(10);
    expect(predictionPoints('0-5', '6-10')).toBe(3);
    expect(predictionPoints('11+', '6-10')).toBe(3);
    expect(predictionPoints('0-5', '11+')).toBe(0);
  });

  it('normalises lenient bucket spellings', () => {
    expect(normaliseBucket('0-5')).toBe('0-5');
    expect(normaliseBucket(' 6 – 10 ')).toBe('6-10');
    expect(normaliseBucket('11 +')).toBe('11+');
    expect(normaliseBucket('11plus')).toBe('11+');
    expect(normaliseBucket('7-9')).toBeNull();
  });

  it('coerces numeric strings and rejects out-of-range overs', () => {
    expect(predictionSchema.parse({ innings: '1', over: '7', bucket: '0-5' })).toEqual({ innings: 1, over: 7, bucket: '0-5' });
    expect(predictionSchema.safeParse({ innings: 1, over: 21, bucket: '0-5' }).success).toBe(false);
    expect(predictionSchema.safeParse({ innings: 1, over: 3, bucket: 'lots' }).success).toBe(false);
  });
});

describe('auth and chat schemas', () => {
  it('ignores a role in the signup body and lowercases the email', () => {
    const out = signupSchema.parse({ email: '  Fan@Example.COM ', password: 'longenough', name: 'A', role: 'admin' });
    expect(out).toEqual({ email: 'fan@example.com', password: 'longenough', name: 'A' });
    expect('role' in out).toBe(false);
  });

  it('accepts plus-addressing and requires 8+ char passwords', () => {
    expect(signupSchema.safeParse({ email: 'a+tag@x.local', password: '12345678' }).success).toBe(true);
    expect(signupSchema.safeParse({ email: 'a@x.io', password: 'short' }).success).toBe(false);
  });

  it('trims chat text, strips control characters and bounds length', () => {
    expect(chatSchema.parse({ text: '  what a six!\u0007 ' }).text).toBe('what a six!');
    expect(chatSchema.safeParse({ text: '   ' }).success).toBe(false);
    expect(chatSchema.safeParse({ text: 'x'.repeat(281) }).success).toBe(false);
  });
});
