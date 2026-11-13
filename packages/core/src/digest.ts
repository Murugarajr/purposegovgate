import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** Keyed Request Digest: HMAC-SHA-256 over the canonical Material Parameters (design 5.2). The key is never exported. */
export function requestDigest(key: string | Buffer, canonical: string): Buffer {
  return createHmac('sha256', key).update(canonical, 'utf8').digest();
}

export function digestsEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export const sha256Hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
