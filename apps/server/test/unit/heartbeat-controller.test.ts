import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/db/pool';
import {
  EXIT_SLOT_LOST,
  HEARTBEAT_FAST_RETRY_MS,
  HEARTBEAT_FENCE_MS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TTL_MS,
  startHeartbeat,
  type HeartbeatStateChange,
} from '../../src/heartbeat';
// The heartbeat state machine (connection-timeout reliability, first increment), without a database: beats, the ownership
// check and the clock are injected; timers are fake. The Db is never queried: stop()'s own-row delete fails and is ignored,
// exactly as it is in production when the database is unreachable.
const db = {} as Db;
type Step = 'ok' | 'gone' | 'fail' | 'slow-fail' | 'hang';

function script(steps: Step[], fallback: Step = 'ok') {
  let calls = 0;
  const beatOnce = vi.fn(async () => {
    const s = steps[calls] ?? fallback;
    calls += 1;
    if (s === 'ok') return true;
    if (s === 'gone') return false;
    if (s === 'fail') throw new Error('Connection terminated due to connection timeout');
    if (s === 'slow-fail') {
      await new Promise((r) => setTimeout(r, 3_000)); // the pool's 3 s connection timeout
      throw new Error('Connection terminated due to connection timeout');
    }
    return new Promise<boolean>(() => {}); // never settles
  });
  return beatOnce;
}
function start(steps: Step[], opts: { owned?: boolean; fallback?: Step } = {}) {
  const changes: HeartbeatStateChange[] = [];
  const onSlotLost = vi.fn();
  const checkOwnership = vi.fn(async () => opts.owned ?? true);
  const beatOnce = script(steps, opts.fallback);
  const hb = startHeartbeat(db, 'instance-under-test', {
    now: () => Date.now(),
    lastSuccessAt: Date.now(),
    beatOnce,
    checkOwnership,
    onStateChange: (c) => changes.push(c),
    onSlotLost,
    onError: () => {},
  });
  return { hb, changes, onSlotLost, checkOwnership, beatOnce };
}
const tos = (changes: HeartbeatStateChange[]) => changes.map((c) => c.to);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('heartbeat state machine', () => {
  it('uses the approved timing: 5 s beats, 1 s fast retry, fenced at 15 s (below the 20 s TTL), exit code 3 on a lost slot', () => {
    expect([HEARTBEAT_INTERVAL_MS, HEARTBEAT_FAST_RETRY_MS, HEARTBEAT_FENCE_MS, HEARTBEAT_TTL_MS, EXIT_SLOT_LOST]).toEqual([5_000, 1_000, 15_000, 20_000, 3]);
    expect(HEARTBEAT_FENCE_MS).toBeLessThan(HEARTBEAT_TTL_MS);
  });

  it('normal: renews every interval and reports no state change', async () => {
    const { hb, changes, beatOnce } = start([]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(beatOnce).toHaveBeenCalledTimes(6);
    expect(hb.state()).toBe('normal');
    expect(hb.isFenced()).toBe(false);
    expect(changes).toEqual([]);
    await hb.stop();
  });

  it('one transient failure: degraded, a fast retry 1 s later recovers, and it is never fenced', async () => {
    const { hb, changes, beatOnce } = start(['fail', 'ok']);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(hb.state()).toBe('degraded');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(beatOnce).toHaveBeenCalledTimes(2);
    expect(hb.state()).toBe('normal');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tos(changes)).toEqual(['degraded', 'normal']);
    await hb.stop();
  });

  it('one slow transient failure (3 s timeout) followed by a successful retry is never fenced', async () => {
    const { hb, changes } = start(['slow-fail', 'ok']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tos(changes)).toEqual(['degraded', 'normal']);
    expect(hb.isFenced()).toBe(false);
    await hb.stop();
  });

  it('two consecutive (slow) failures: fenced before the 20 s TTL', async () => {
    const { hb, changes } = start(['slow-fail', 'slow-fail'], { fallback: 'slow-fail' });
    await vi.advanceTimersByTimeAsync(HEARTBEAT_FENCE_MS - 1_000);
    expect(hb.isFenced()).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000); // the watchdog ticks every second
    expect(hb.state()).toBe('fenced');
    expect(hb.isFenced()).toBe(true);
    const fenced = changes.find((c) => c.to === 'fenced')!;
    expect(fenced.msSinceLastSuccess).toBeGreaterThanOrEqual(HEARTBEAT_FENCE_MS);
    expect(fenced.msSinceLastSuccess).toBeLessThan(HEARTBEAT_TTL_MS);
    await hb.stop();
  });

  it('a beat that never settles still fences at 15 s (the watchdog does not wait for it)', async () => {
    const { hb } = start(['hang']);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_FENCE_MS + 1_000);
    expect(hb.state()).toBe('fenced');
  });

  it('recovery: the first success after fencing re-checks ownership, then resumes', async () => {
    const { hb, changes, checkOwnership } = start(['slow-fail', 'slow-fail', 'slow-fail', 'ok']);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(checkOwnership).toHaveBeenCalledTimes(1);
    expect(tos(changes)).toEqual(['degraded', 'fenced', 'normal']);
    expect(hb.isFenced()).toBe(false);
    await hb.stop();
  });

  it('recovery when another live server holds the slot: slot lost, reported once, no further beats', async () => {
    const { hb, changes, onSlotLost, beatOnce } = start(['slow-fail', 'slow-fail', 'slow-fail', 'ok'], { owned: false });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(hb.state()).toBe('slot_lost');
    expect(hb.isFenced()).toBe(true);
    expect(onSlotLost).toHaveBeenCalledTimes(1);
    const calls = beatOnce.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(beatOnce.mock.calls.length).toBe(calls);
    expect(tos(changes).at(-1)).toBe('slot_lost');
    await hb.stop();
  });

  it('a renewal that finds no row (another server claimed the slot): slot lost at once, and the row is never written back', async () => {
    const { hb, onSlotLost, beatOnce } = start(['ok', 'gone']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(hb.state()).toBe('slot_lost');
    expect(onSlotLost).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(beatOnce).toHaveBeenCalledTimes(2); // nothing runs after the lost slot, so nothing can re-create the row
    await hb.stop();
  });

  it('stop() resolves in every state and stops further beats', async () => {
    const cases: { steps: Step[]; fallback: Step; expected: string }[] = [
      { steps: [], fallback: 'ok', expected: 'normal' },
      { steps: ['fail'], fallback: 'fail', expected: 'fenced' },
      { steps: ['gone'], fallback: 'ok', expected: 'slot_lost' },
    ];
    for (const { steps, fallback, expected } of cases) {
      const { hb, beatOnce } = start(steps, { fallback });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(hb.state()).toBe(expected);
      await expect(hb.stop()).resolves.toBeUndefined();
      const calls = beatOnce.mock.calls.length;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(beatOnce.mock.calls.length).toBe(calls);
    }
  });

  it('state-change events carry only numbers and state names', async () => {
    const { hb, changes } = start(['slow-fail', 'slow-fail', 'slow-fail', 'ok']);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(changes.length).toBeGreaterThan(0);
    for (const c of changes) {
      expect(Object.keys(c).sort()).toEqual(['consecutiveFailures', 'from', 'msSinceLastSuccess', 'to']);
      expect(Number.isInteger(c.consecutiveFailures) && Number.isInteger(c.msSinceLastSuccess)).toBe(true);
      expect(['normal', 'degraded', 'fenced', 'slot_lost']).toContain(c.to);
    }
    await hb.stop();
  });
});
