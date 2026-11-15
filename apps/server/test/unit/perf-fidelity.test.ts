import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixturesFromSeed, planWorkload, runLoad, summarizeLoad } from '../../../../scripts/perf-lib';
// Task 28 (R26, design 10.4), harness fidelity: does the dependency-free load generator MEASURE latency correctly under the specified shape (5 agents, 10 requests per second)? It is pointed at a local
// STUB server whose response time for the n-th request is known exactly (10 ms + 5 ms * (n mod 20): twenty equally likely values from 10 to 105 ms), so the percentiles it must report are known in advance:
// with whole repeats of those twenty values the nearest-rank p50 is 55 ms, p95 is 100 ms and p99 is 105 ms. The stub is NOT the system under test and nothing here is a performance measurement of
// PurposeGovGate: it measures the measuring instrument. The suite runs it for 6 seconds; PERF_FIDELITY_SECONDS=60 runs the full documented duration against the stub.
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SECONDS = Number(process.env.PERF_FIDELITY_SECONDS ?? 6);
const arrivals: { at: number; ref: string }[] = [];
let server: ReturnType<typeof createServer>;
let port: number;
beforeAll(async () => {
  let n = 0;
  server = createServer((req, res) => {
    const index = n++;
    arrivals.push({ at: performance.now(), ref: String(req.headers['x-pgg-requester-session']) });
    req.resume();
    req.on('end', () => setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ decision: 'ALLOW' }));
    }, 10 + 5 * (index % 20)));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));

describe('the load generator against a stub with known response times', () => {
  it(`at 5 agents and 10 requests per second for ${SECONDS} s it keeps its schedule and reports p50, p95 and p99 that match the known values`, async () => {
    const plan = planWorkload({ agents: 5, ratePerSecond: 10, durationSeconds: SECONDS });
    expect(plan).toHaveLength(10 * SECONDS);
    const refs = ['r0', 'r1', 'r2', 'r3', 'r4'];
    const fixtures = fixturesFromSeed(JSON.parse(readFileSync(path.join(ROOT, 'config', 'governance.seed.json'), 'utf8')));
    const target = { host: '127.0.0.1', port, integrationKey: 'stub', refs, fixtures, generation: '01990000-0000-7000-8000-000000000000' };
    // The same warm-up `npm run perf` does (2 seconds, not measured). Without it the very first request of a new process pays a one-time cost of about 50 ms (measured: 47 ms on the first request, at most 7 ms
    // extra on every other). 20 warm-up requests are exactly one cycle of the stub's response pattern, so the measured run starts at the beginning of a cycle.
    await runLoad(target, planWorkload({ agents: 5, ratePerSecond: 10, durationSeconds: 2 }), 5);
    arrivals.length = 0;
    const t0 = performance.now();
    const obs = await runLoad(target, plan, 5);
    const report = summarizeLoad(obs, performance.now() - t0);

    // The shape: all sent, five agents, even share, the documented rate.
    expect(report.requests).toBe(plan.length);
    expect(report.failed).toBe(0);
    expect(new Set(arrivals.map((a) => a.ref))).toEqual(new Set(refs));
    for (const r of refs) expect(arrivals.filter((a) => a.ref === r)).toHaveLength(plan.length / 5);
    expect(report.achievedRatePerSecond).toBeGreaterThan(9);
    expect(report.achievedRatePerSecond).toBeLessThan(10.6);
    const gaps = arrivals.slice(1).map((a, i) => a.at - arrivals[i]!.at);
    const meanGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    expect(meanGap).toBeGreaterThan(95);
    expect(meanGap).toBeLessThan(105);
    expect(report.maxLagMs).toBeLessThan(100); // the generator, not the server, was never the bottleneck

    // The measurement: the known percentiles, plus a little timer and loopback overhead and never less (a response cannot arrive before the stub sent it).
    const { p50, p95, p99, min, max, count } = report.service;
    expect(count).toBe(plan.length);
    expect(min).toBeGreaterThanOrEqual(9.5);
    expect(p50).toBeGreaterThanOrEqual(54.5);
    expect(p50).toBeLessThan(55 + 25);
    expect(p95).toBeGreaterThanOrEqual(99.5);
    expect(p95).toBeLessThan(100 + 25);
    expect(p99).toBeGreaterThanOrEqual(104.5);
    // With 60 samples (the suite's 6 seconds) p99 IS the single slowest sample, so one scheduling hiccup on a busy machine moves it (seen: 152 ms while other test files ran in parallel). The 60-second run has
    // 600 samples, so its p99 is the sixth slowest and gets the tight bound.
    const slack = SECONDS >= 60 ? 25 : 100;
    expect(p99).toBeLessThan(105 + slack);
    expect(max).toBeLessThan(105 + slack + 60);
    expect(p50).toBeLessThanOrEqual(p95);
    expect(p95).toBeLessThanOrEqual(p99);
  }, (SECONDS + 30) * 1000);
});
