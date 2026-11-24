import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// The production bootstrap (src/index.ts) has side effects and cannot be imported by a test, so this guards the wiring statically: BOTH sweepers are started
// there with no test callback, and BOTH are stopped on shutdown, after which the process closes the server and the database.
const src = readFileSync(path.resolve(__dirname, '../../src/index.ts'), 'utf8');
describe('production bootstrap', () => {
  it('starts the expiry sweeper and the dispatch sweeper, and stops both before closing the server and the database', () => {
    expect(src).toMatch(/startSweeper\(\{ db \}/);
    expect(src).toMatch(/startPeriodic\(\(\) => sweepDispatchOnce\(\{ db, modelTimeoutMs: config\.modelTimeoutMs \}\)/);
    const stopOrder = ['await sweeper.stop()', 'await dispatchSweeper.stop()', 'await app.close()', 'await db.destroy()'].map((s) => src.indexOf(s));
    expect(stopOrder.every((i) => i >= 0)).toBe(true);
    expect([...stopOrder].sort((a, b) => a - b)).toEqual(stopOrder);
  });
  it('starts the monitor (every 5 s, no callback needed) and stops it on shutdown, after the sweepers and before the server and the database close', () => {
    expect(src).toMatch(/startMonitor\(\{ db \}, \{ intervalMs: 5000,/);
    const order = ['await dispatchSweeper.stop()', 'await monitor.stop()', 'await app.close()', 'await db.destroy()'].map((x) => src.indexOf(x));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(src).not.toMatch(/onScan/); // the monitor's work does not depend on a callback
  });
  it('claims a server slot before the app is built (a second live server is refused), starts the heartbeat writer, and removes its own heartbeat after the server closes and before the database does', () => {
    const claim = src.indexOf('await claimServerSlot(db, instanceId)');
    expect(claim).toBeGreaterThan(src.indexOf('await assertReadCommitted(db)'));
    expect(claim).toBeLessThan(src.indexOf('await buildServer('));
    expect(src).toMatch(/startHeartbeat\(db, instanceId,/);
    const order = ['await monitor.stop()', 'await app.close()', 'await heartbeat.stop()', 'await db.destroy()'].map((x) => src.indexOf(x));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(src).not.toMatch(/agent.*heartbeat|heartbeat.*agent/i); // only the server writes a heartbeat (S6 amendment 3)
  });
  it('never starts either sweeper only when a callback is supplied: the work does not depend on onSweep or onResult', () => {
    expect(src).not.toMatch(/onSweep|onResult/);
  });
  it('counts the heartbeat age from the start of the claim, and wires the fencing, recovery and slot-loss handlers', () => {
    const started = src.indexOf('const claimStartedAt = performance.now()');
    expect(started).toBeGreaterThan(src.indexOf('await assertReadCommitted(db)'));
    expect(started).toBeLessThan(src.indexOf('await claimServerSlot(db, instanceId)'));
    expect(src).toMatch(/startHeartbeat\(db, instanceId, \{\s*lastSuccessAt: claimStartedAt,/);
    expect(src).toMatch(/onStateChange: logHeartbeatState/);
    expect(src).toMatch(/onSlotLost: \(\) => void shutdown\(EXIT_SLOT_LOST\)/);
  });
  it('pauses all three background jobs while fenced, and refuses state-changing requests through the app', () => {
    expect(src).toMatch(/const jobsMayRun = \(\) => !heartbeat\.isFenced\(\)/);
    expect(src.match(/shouldRun: jobsMayRun/g)).toHaveLength(3);
    expect(src).toMatch(/buildServer\(\{ config, db, isFenced: \(\) => fencedNow\(\) \}\)/);
    expect(src).toMatch(/fencedNow = \(\) => heartbeat\.isFenced\(\)/);
  });
  it('one clean shutdown for the signals (exit 0) and a lost slot (exit 3), with the stop order unchanged', () => {
    expect(src).toMatch(/process\.on\(sig, \(\) => void shutdown\(0\)\)/);
    const body = src.slice(src.indexOf('shutdown = async (code: number) => {'));
    const order = ['if (shuttingDown) return', 'await sweeper.stop()', 'await dispatchSweeper.stop()', 'await monitor.stop()', 'await app.close()', 'await heartbeat.stop()', 'await db.destroy()', 'process.exit(code)'].map((x) =>
      body.indexOf(x),
    );
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(src).toMatch(/if \(code === EXIT_SLOT_LOST\) app\.log\.error\(\{ exitCode: code \}, 'clean shutdown after the heartbeat slot was lost'\)/);
    expect(src).toMatch(/if \(pendingExit !== null\) void shutdown\(pendingExit\)/);
    expect(src).not.toMatch(/process\.exit\(0\)/); // every exit after startup goes through shutdown(code)
  });
});
