/**
 * Login failure tracking (L1 remediation). Failures are counted per key (`username|peer address`, in memory only: nothing is
 * persisted or logged). Below the threshold every attempt is evaluated. At or over it, one attempt is evaluated per slot and
 * the others are answered at once with a short Retry-After, so a correct password is never refused for long and nothing waits
 * on the server. The store is bounded: records expire a fixed time after their last failure, and at the cap the oldest
 * below-threshold record is removed; at-or-over-threshold records are never removed early. Pure and synchronous: every
 * time is passed in, so it can be tested without timers.
 */
export const LOGIN_THRESHOLD = 10;
/** A record is forgotten this long after its last failure. */
export const LOGIN_MEMORY_MS = 5 * 60_000;
/** At or over the threshold, one attempt is evaluated per slot. 30 s keeps the long-run ceiling at today's 10 per 5 minutes. */
export const LOGIN_SLOT_MS = 30_000;
export const LOGIN_MAX_RECORDS = 20_000;
const OVERFLOW_NOTICE_MS = 60_000;
/** Reserved key for the shared overflow record. It contains a character a parsed username|address key never starts with. */
const OVERFLOW_KEY = '\u0000overflow';

export type LoginOutcome = 'success' | 'failure' | 'aborted';
export interface LoginTicket {
  readonly key: string;
}
export type Admission = { kind: 'evaluate'; ticket: LoginTicket } | { kind: 'throttled'; retryAfterSeconds: number };
export interface LoginThrottle {
  admit(key: string, nowMs: number): Admission;
  settle(ticket: LoginTicket, outcome: LoginOutcome, nowMs: number): void;
  /** The number of records held, for tests. */
  size(): number;
}
export interface LoginThrottleOptions {
  threshold?: number;
  memoryMs?: number;
  slotMs?: number;
  maxRecords?: number;
  /** Counts only, at most once per minute, when a new key has to share the overflow record. */
  onOverflow?: (counts: { records: number; overflowAdmissions: number }) => void;
}

interface Rec {
  failures: number;
  inflight: number;
  lastFailureAt: number;
  nextAttemptAt: number;
}
interface Ticket extends LoginTicket {
  settled: boolean;
}

export function createLoginThrottle(opts: LoginThrottleOptions = {}): LoginThrottle {
  const threshold = opts.threshold ?? LOGIN_THRESHOLD;
  const memoryMs = opts.memoryMs ?? LOGIN_MEMORY_MS;
  const slotMs = opts.slotMs ?? LOGIN_SLOT_MS;
  const maxRecords = opts.maxRecords ?? LOGIN_MAX_RECORDS;
  const slotSeconds = Math.max(1, Math.ceil(slotMs / 1000));
  const records = new Map<string, Rec>();
  let overflowAdmissions = 0;
  let lastOverflowNotice = Number.NEGATIVE_INFINITY;

  const expired = (r: Rec, now: number) => r.inflight === 0 && now >= r.lastFailureAt + memoryMs && now >= r.nextAttemptAt;
  // Records are re-inserted on each failure, so the oldest last failure is at the front: prune from there.
  const prune = (now: number) => {
    for (const [k, r] of records) {
      if (k === OVERFLOW_KEY) {
        if (expired(r, now)) records.delete(k);
        continue;
      }
      if (!expired(r, now)) break;
      records.delete(k);
    }
  };
  const evictOneBelowThreshold = (): boolean => {
    for (const [k, r] of records) {
      if (k !== OVERFLOW_KEY && r.inflight === 0 && r.failures + r.inflight < threshold) {
        records.delete(k);
        return true;
      }
    }
    return false;
  };
  const fresh = (): Rec => ({ failures: 0, inflight: 0, lastFailureAt: Number.NEGATIVE_INFINITY, nextAttemptAt: Number.NEGATIVE_INFINITY });
  // One place in the cap is kept for the overflow record, so the store never holds more than maxRecords records in all.
  const keyedFull = () => records.size - (records.has(OVERFLOW_KEY) ? 1 : 0) >= maxRecords - 1;
  const resolve = (key: string, now: number): string => {
    if (records.has(key)) return key;
    if (keyedFull()) prune(now);
    if (keyedFull() && !evictOneBelowThreshold()) {
      overflowAdmissions += 1;
      if (now - lastOverflowNotice >= OVERFLOW_NOTICE_MS) {
        lastOverflowNotice = now;
        opts.onOverflow?.({ records: records.size, overflowAdmissions });
      }
      if (!records.has(OVERFLOW_KEY)) records.set(OVERFLOW_KEY, fresh());
      return OVERFLOW_KEY;
    }
    records.set(key, fresh());
    return key;
  };
  const retryAfter = (r: Rec, now: number) => Math.min(slotSeconds, Math.max(1, Math.ceil((r.nextAttemptAt - now) / 1000)));

  return {
    admit(key, now) {
      prune(now);
      const k = resolve(key, now);
      const r = records.get(k)!;
      if (r.failures >= threshold) {
        if (now < r.nextAttemptAt) return { kind: 'throttled', retryAfterSeconds: retryAfter(r, now) };
        r.nextAttemptAt = now + slotMs; // the slot is reserved before the caller awaits anything
        r.inflight += 1;
        return { kind: 'evaluate', ticket: { key: k, settled: false } as Ticket };
      }
      // Attempts already in progress count toward the threshold, so parallel requests cannot overshoot it.
      if (r.failures + r.inflight >= threshold) return { kind: 'throttled', retryAfterSeconds: slotSeconds };
      r.inflight += 1;
      return { kind: 'evaluate', ticket: { key: k, settled: false } as Ticket };
    },
    settle(ticket, outcome, now) {
      const t = ticket as Ticket;
      if (t.settled) return;
      t.settled = true;
      const r = records.get(t.key);
      if (!r) return;
      r.inflight = Math.max(0, r.inflight - 1);
      if (outcome === 'success') {
        if (t.key !== OVERFLOW_KEY) records.delete(t.key);
        return;
      }
      if (outcome === 'failure') {
        const wasBelow = r.failures < threshold;
        r.failures += 1;
        r.lastFailureAt = now;
        records.delete(t.key); // re-insert: the front of the map stays the oldest last failure
        records.set(t.key, r);
        if (wasBelow && r.failures >= threshold) r.nextAttemptAt = now + slotMs;
        return;
      }
      // aborted: the evaluation threw before an outcome; it is not counted as a failure
      if (r.failures === 0 && r.inflight === 0 && t.key !== OVERFLOW_KEY) records.delete(t.key);
    },
    size: () => records.size,
  };
}
