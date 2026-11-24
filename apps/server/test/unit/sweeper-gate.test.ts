import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startPeriodic } from '../../src/governance/sweeper';
// The optional run gate on background jobs: while the heartbeat is fenced, ticks run nothing and the schedule continues.
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('startPeriodic run gate', () => {
  it('while shouldRun is false, the step does not run, ticks continue, and it runs again once allowed', async () => {
    let allowed = false;
    const step = vi.fn(async () => 'done');
    const handle = startPeriodic(step, { intervalMs: 1_000, shouldRun: () => allowed });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(step).not.toHaveBeenCalled();
    allowed = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(step).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(step).toHaveBeenCalledTimes(3);
    allowed = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(step).toHaveBeenCalledTimes(3);
    await handle.stop();
  });

  it('without shouldRun the behaviour is unchanged: the step runs every interval', async () => {
    const step = vi.fn(async () => 'done');
    const handle = startPeriodic(step, { intervalMs: 1_000 });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(step).toHaveBeenCalledTimes(3);
    await handle.stop();
  });

  it('a gated tick reports neither a result nor an error', async () => {
    const onResult = vi.fn();
    const onError = vi.fn();
    const handle = startPeriodic(async () => 'done', { intervalMs: 1_000, shouldRun: () => false, onResult, onError });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onResult).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    await handle.stop();
  });
});
