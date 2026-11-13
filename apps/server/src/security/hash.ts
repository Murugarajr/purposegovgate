import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const sha256Hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
export const hmacHex = (secret: string, s: string): string => createHmac('sha256', secret).update(s, 'utf8').digest('hex');
export const randomToken = (prefix = '', bytes = 32): string => `${prefix}${randomBytes(bytes).toString('base64url')}`;

/** Constant-time string comparison (hashes both sides so lengths don't leak). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}
