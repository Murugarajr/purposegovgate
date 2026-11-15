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
  it('never starts either sweeper only when a callback is supplied: the work does not depend on onSweep or onResult', () => {
    expect(src).not.toMatch(/onSweep|onResult/);
  });
});
