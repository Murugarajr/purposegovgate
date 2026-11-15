import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULTS, MIX_BLOCK, PERF_DB_NAME, PerfConfigError, assertPerfDatabase, fixturesFromSeed, parseArgs, parseTimingLog, percentile, planWorkload, requestBody, summarize, validateConfig,
} from '../../../../scripts/perf-lib';
// Task 28 (R26, design 10.4, S6 amendment 9): the decisions and arithmetic of the performance harness, and its dry run as a real process. No database, no server, no network.
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const seed = JSON.parse(readFileSync(path.join(ROOT, 'config', 'governance.seed.json'), 'utf8'));
const GOOD_ENV = { PGG_OWNER_PASSWORD: 'x', PGG_APP_PASSWORD: 'x', PGG_OPERATOR_DB_PASSWORD: 'x' } as NodeJS.ProcessEnv;

describe('arguments', () => {
  it('default to the documented workload: five agents, ten requests a second, sixty seconds', () => {
    expect(parseArgs([])).toMatchObject({ dryRun: false, agents: 5, ratePerSecond: 10, durationSeconds: 60, pages: false, pageRepeats: 10 });
    expect(DEFAULTS).toEqual({ agents: 5, ratePerSecond: 10, durationSeconds: 60, pageRepeats: 10 });
    expect(parseArgs(['--dry-run', '--pages', '--agents', '3', '--rate', '6', '--duration', '5', '--page-repeats', '2', '--out', 'x.json'])).toMatchObject({ dryRun: true, pages: true, agents: 3, ratePerSecond: 6, durationSeconds: 5, pageRepeats: 2, out: 'x.json' });
  });
  it('refuse unknown flags, zero, negatives, fractions, text, and a missing value', () => {
    for (const bad of [['--nope'], ['--rate', '0'], ['--rate', '-1'], ['--rate', '1.5'], ['--duration', 'abc'], ['--agents'], ['--duration', '601'], ['--out']]) {
      expect(() => parseArgs(bad), bad.join(' ')).toThrow(PerfConfigError);
    }
  });
});

describe('configuration', () => {
  it('always targets pgg_perf and ignores PGG_DB_NAME, which .env sets to the development database', () => {
    const r = validateConfig({ ...GOOD_ENV, PGG_DB_NAME: 'pgg_dev' }, parseArgs([]));
    expect(r.database).toBe(PERF_DB_NAME);
    expect(r.problems).toEqual([]);
    for (const name of ['pgg_dev', 'pgg_test', 'pgg_e2e', 'pgg_reset_check', 'postgres', '']) expect(() => assertPerfDatabase(name), name).toThrow(PerfConfigError);
    expect(() => assertPerfDatabase('pgg_perf')).not.toThrow();
  });
  it('refuses a variable that could redirect the run, a remote host, a missing credential, an impossible agent count, and a preset timing file', () => {
    const problems = (env: NodeJS.ProcessEnv, argv: string[] = []) => validateConfig({ ...GOOD_ENV, ...env }, parseArgs(argv)).problems.join(' | ');
    expect(problems({ DATABASE_URL: 'postgres://x' })).toMatch(/DATABASE_URL/);
    for (const v of ['PGSERVICE', 'PGSERVICEFILE', 'PGDATABASE', 'PGHOST', 'PGPORT']) expect(problems({ [v]: 'x' }), v).toMatch(new RegExp(v));
    expect(problems({ PGG_DB_HOST: 'db.example.com' })).toMatch(/local database cluster/);
    expect(problems({ PGG_OWNER_PASSWORD: '' })).toMatch(/PGG_OWNER_PASSWORD is not set/);
    expect(problems({}, ['--agents', '20', '--rate', '10'])).toMatch(/--agents cannot exceed --rate/);
    expect(problems({ PGG_TIMING_LOG: '/tmp/x' })).toMatch(/PGG_TIMING_LOG/);
    expect(problems({})).toBe('');
  });
});

describe('the schedule', () => {
  const plan = planWorkload(parseArgs([]));
  it('is 600 evenly spaced requests over 60 seconds, dealt to the five agents in turn', () => {
    expect(plan).toHaveLength(600);
    expect(plan[0]!.atMs).toBe(0);
    expect(plan[1]!.atMs).toBe(100);
    expect(plan.at(-1)!.atMs).toBe(59_900);
    expect(plan.every((p, i) => p.index === i && p.atMs === i * 100 && p.agent === i % 5)).toBe(true);
    for (let a = 0; a < 5; a++) expect(plan.filter((p) => p.agent === a)).toHaveLength(120);
  });
  it('mixes six allowed reads, two denied reads and two refund intakes in every ten', () => {
    expect(MIX_BLOCK.filter((k) => k === 'READ_ALLOWED')).toHaveLength(6);
    expect(MIX_BLOCK.filter((k) => k === 'READ_DENIED')).toHaveLength(2);
    expect(MIX_BLOCK.filter((k) => k === 'REFUND_INTAKE')).toHaveLength(2);
    const count = (k: string) => plan.filter((p) => p.kind === k).length;
    expect([count('READ_ALLOWED'), count('READ_DENIED'), count('REFUND_INTAKE')]).toEqual([360, 120, 120]);
  });
});

describe('percentiles', () => {
  it('use the nearest-rank rule and invent nothing for an empty list', () => {
    const v = Array.from({ length: 100 }, (_, i) => i + 1);
    expect([percentile(v, 50), percentile(v, 95), percentile(v, 99), percentile(v, 100), percentile(v, 0)]).toEqual([50, 95, 99, 100, 1]);
    expect(percentile([7], 99)).toBe(7);
    expect(percentile([], 50)).toBeNaN();
    const s = summarize([5, 1, 3, 2, 4]);
    expect(s).toMatchObject({ count: 5, min: 1, max: 5, mean: 3, p50: 3, p95: 5, p99: 5 });
    expect(summarize([]).count).toBe(0);
    expect(summarize([]).p95).toBeNaN();
  });
});

describe('the server timing file', () => {
  it('is read line by line; anything that is not exactly a known step with a duration is counted and skipped', () => {
    const text = [
      '{"ts":"2026-11-13T10:00:00.000Z","name":"evaluate","ms":1.5}',
      '{"ts":"2026-11-13T10:00:00.001Z","name":"intake_tx","ms":12.25}',
      '{"ts":"2026-11-13T10:00:00.002Z","name":"evaluate","ms":2.5}',
      '{"ts":"x","name":"other","ms":3}',
      '{"ts":"x","name":"evaluate","ms":-1}',
      '{"ts":"x","name":"evaluate","ms":"fast"}',
      'not json', '', '{"name":"evaluate","ms":1}',
    ].join('\n');
    const r = parseTimingLog(text);
    expect(r.byName.evaluate).toEqual([1.5, 2.5]);
    expect(r.byName.intake_tx).toEqual([12.25]);
    expect(r.skipped).toBe(5);
  });
});

describe('the workload requests', () => {
  const f = fixturesFromSeed(seed);
  it('are read from the seed file: the agent, the permitted fields, the denied dataset and the refund tool', () => {
    expect(f.agentVersion).toBe('1.0.0');
    expect(f.ticketDataset.fields).toEqual(['ticket_id', 'subject', 'status', 'summary']);
    expect(f.hrDataset.id).not.toBe(f.ticketDataset.id);
    expect(() => fixturesFromSeed({ agents: [], datasets: [], tools: [], permissions: [] })).toThrow(PerfConfigError);
  });
  it('are distinct, synthetic and carry only the fields the Gateway takes', () => {
    const generation = '01990000-0000-7000-8000-000000000000';
    const bodies = (['READ_ALLOWED', 'READ_DENIED', 'REFUND_INTAKE'] as const).flatMap((k) => [requestBody(k, f, generation), requestBody(k, f, generation)]);
    expect(new Set(bodies.map((b) => b.idempotency_key)).size).toBe(6);
    expect(new Set(bodies.map((b) => b.correlation_id)).size).toBe(6);
    expect(bodies.every((b) => b.environment_generation === generation)).toBe(true);
    expect(requestBody('READ_ALLOWED', f, generation)).toMatchObject({ action_type: 'DATA_ACCESS', operation: 'READ', resource_id: f.ticketDataset.id, requested_fields: f.ticketDataset.fields });
    expect(requestBody('READ_DENIED', f, generation)).toMatchObject({ resource_id: f.hrDataset.id });
    expect(requestBody('REFUND_INTAKE', f, generation)).toMatchObject({ action_type: 'TOOL_INVOCATION', operation: 'FINANCIAL', resource_id: f.refundTool.id });
  });
});

describe('npm run perf -- --dry-run, as a real process', () => {
  const run = (args: string[], env: Record<string, string | undefined>) => spawnSync(process.execPath, ['--import', 'tsx', path.join(ROOT, 'scripts/perf.ts'), ...args], { cwd: ROOT, env: { ...process.env, ...env } as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 60_000 });
  // The cluster port is closed (1) and the development database is named in the environment: a dry run that connected anywhere, or that took the name from there, would fail or touch it.
  const safe = { ...GOOD_ENV, PGG_DB_PORT: '1', PGG_DB_NAME: 'pgg_dev', DATABASE_URL: undefined, PGG_TIMING_LOG: undefined, PGHOST: undefined, PGPORT: undefined, PGDATABASE: undefined, PGSERVICE: undefined, PGSERVICEFILE: undefined };
  it('validates the configuration, prints the plan, and creates, starts and connects to nothing', () => {
    const r = run(['--dry-run', '--pages'], safe);
    expect(r.status, r.stderr).toBe(0);
    const json = JSON.parse(r.stdout.slice(0, r.stdout.lastIndexOf('}') + 1));
    expect(json).toMatchObject({ mode: 'dry-run', database: 'pgg_perf', cluster: '127.0.0.1:1', problems: [] });
    expect(json.workload).toMatchObject({ agents: 5, ratePerSecond: 10, durationSeconds: 60, requests: 600, perKind: { READ_ALLOWED: 360, READ_DENIED: 120, REFUND_INTAKE: 120 } });
    expect(json.targetsNotResults).toEqual({ evaluationP95Ms: 500, dashboardMs: 2000, timelineMs: 2000 });
    expect(r.stdout).toMatch(/perf dry run OK: nothing was created, started or connected/);
    expect(r.stdout).not.toMatch(/PASSWORD|itk_|postgres:\/\//); // names a variable nowhere, shows no key and no connection string
  }, 90_000);
  it('fails a missing credential or a redirecting variable without doing anything, and a bad argument is a usage error', () => {
    const missing = run(['--dry-run'], { ...safe, PGG_OWNER_PASSWORD: '' });
    expect(missing.status).toBe(1);
    expect(missing.stdout).toMatch(/PGG_OWNER_PASSWORD is not set/);
    const redirected = run(['--dry-run'], { ...safe, DATABASE_URL: 'postgres://elsewhere/pgg_dev' });
    expect(redirected.status).toBe(1);
    expect(redirected.stdout).toMatch(/DATABASE_URL/);
    expect(run(['--dry-run', '--duration', '0'], safe).status).toBe(2);
  }, 90_000);
});
