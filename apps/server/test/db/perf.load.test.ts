import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixturesFromSeed, parseArgs, parseTimingLog, planWorkload, runLoad, summarizeLoad } from '../../../../scripts/perf-lib';
import { createTimingSink, type TimingSink } from '../../src/timing';
import { type Harness } from './harness';
import { createResetCheckEnv, type ResetEnv } from './reset-kit';
import { REPO_ROOT } from './test-target';
// Task 28 (R26, design 10.4): the load generator and the server's timing file, exercised against a disposable database (pgg_reset_check) over loopback for two seconds. This is not the performance run: it proves the
// generator speaks the Gateway's protocol, that each kind of request gets the verdict it should, and that the timing file holds step names and durations and nothing else. It measures nothing
// that EVALUATION.md may report.
let re: ResetEnv;
let h: Harness;
let dir: string;
let sink: TimingSink;
let file: string;
let port: number;
beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'pgg-perf-'));
  file = path.join(dir, 'timing.jsonl');
  sink = createTimingSink(file);
  re = await createResetCheckEnv(); // its own disposable database: the refund intakes below leave approval tasks behind
  h = await re.harness({ timing: sink });
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  port = (h.app.server.address() as { port: number }).port;
}, 120_000);
afterAll(async () => {
  await h?.close();
  await sink?.close();
  await re?.drop();
  rmSync(dir, { recursive: true, force: true });
});

describe('perf: the load generator against the real Gateway', () => {
  it('sends the schedule; each kind gets its own verdict; the timing file has one evaluate and one intake_tx line per request, and nothing else', async () => {
    const args = parseArgs(['--agents', '5', '--rate', '10', '--duration', '2']);
    const plan = planWorkload(args);
    expect(plan).toHaveLength(20);
    const refs = await Promise.all(Array.from({ length: args.agents }, () => h.ref()));
    const fixtures = fixturesFromSeed(JSON.parse(readFileSync(path.join(REPO_ROOT, 'config', 'governance.seed.json'), 'utf8')));
    const t0 = performance.now();
    const obs = await runLoad({ host: '127.0.0.1', port, integrationKey: h.secrets.integrationKey, refs, fixtures, generation: h.generation }, plan, args.agents);
    const report = summarizeLoad(obs, performance.now() - t0);
    expect(report.requests).toBe(20);
    expect(report.failed, JSON.stringify(report.byKind)).toBe(0);
    expect(Object.keys(report.byKind[ 'READ_ALLOWED']!.verdicts)).toEqual(['200 ALLOW']);
    expect(Object.keys(report.byKind['READ_DENIED']!.verdicts)).toEqual(['200 DENY']);
    expect(Object.keys(report.byKind['REFUND_INTAKE']!.verdicts)).toEqual(['200 REQUIRE_APPROVAL']);
    expect(report.byKind['READ_ALLOWED']!.count).toBe(12);
    expect(report.service.p95).toBeGreaterThan(0);
    expect(report.achievedRatePerSecond).toBeGreaterThan(5);
    expect(report.achievedRatePerSecond).toBeLessThan(15);
    expect(report.maxLagMs).toBeLessThan(500); // the generator kept to its schedule

    await new Promise((r) => setTimeout(r, 200));
    const text = readFileSync(file, 'utf8');
    const { byName, skipped } = parseTimingLog(text);
    expect(skipped).toBe(0);
    expect(byName.evaluate).toHaveLength(20);
    expect(byName.intake_tx).toHaveLength(20);
    expect(Math.min(...byName.intake_tx)).toBeGreaterThan(0);
    // The intake transaction contains the evaluation, so its duration is never smaller than the sum of its parts for the same step count.
    expect(byName.intake_tx.reduce((a, b) => a + b, 0)).toBeGreaterThan(byName.evaluate.reduce((a, b) => a + b, 0));
    // Only step names and durations are written: no key, request ID, body field, credential or reference.
    for (const line of text.split('\n').filter(Boolean)) expect(Object.keys(JSON.parse(line)).sort()).toEqual(['ms', 'name', 'ts']);
    for (const secret of [h.secrets.integrationKey, ...refs, h.generation, ...Object.values(h.secrets.passwords)]) expect(text).not.toContain(secret);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  }, 60_000);

  it('a request to a stopped server is a connection error, not a hang', async () => {
    const refs = [await h.ref()];
    const fixtures = fixturesFromSeed(JSON.parse(readFileSync(path.join(REPO_ROOT, 'config', 'governance.seed.json'), 'utf8')));
    const obs = await runLoad({ host: '127.0.0.1', port: 1, integrationKey: 'x', refs, fixtures, generation: h.generation }, planWorkload({ agents: 1, ratePerSecond: 2, durationSeconds: 1 }), 1);
    expect(obs.every((o) => o.status === 0 && o.verdict === 'connection_error')).toBe(true);
  }, 30_000);
});
