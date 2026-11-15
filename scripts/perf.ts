// `npm run perf` (task 28, R26, design 10.4, S6 amendment 9). The documented demonstration workload against the deterministic fake provider, with server-side timings and, optionally, Playwright page loads.
//
//   npm run perf -- --dry-run          validates the configuration and prints the plan. It creates nothing, starts nothing and opens NO database connection. This is the automated check.
//   npm run perf                       a REAL run. MANUAL: it creates the disposable database pgg_perf, starts a server on 127.0.0.1:4020, runs the load, and drops pgg_perf again.
//   npm run perf -- --pages            also measures the dashboard and the audit timeline with Playwright (builds the web app first).
//   options: --agents 5 --rate 10 --duration 60 --page-repeats 10 --out <file> --keep-db
//
// It never touches pgg_dev, pgg_test, pgg_e2e or pgg_reset_check, never calls a provider, and writes only under .local/perf/ (git-ignored). Secrets are generated per run and live in process memory only.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { issueRequesterRef } from '../apps/server/src/auth/auth';
import { dbUrl } from '../apps/server/src/config/db-urls';
import { migrateUp } from '../apps/server/src/db/migrate';
import { MIGRATIONS_DIR } from '../apps/server/src/db/migrate-cli';
import { createDb } from '../apps/server/src/db/pool';
import { parseSeed, seedEnvironment } from '../apps/server/src/seed';
import {
  PERF_DB_NAME, PERF_SERVER_PORT, PerfConfigError, assertPerfDatabase, describeHost, fixturesFromSeed, fmt, parseArgs, parseTimingLog, planWorkload, runLoad, summarize, summarizeLoad, validateConfig,
  type PerfArgs, type Summary,
} from './perf-lib';

const root = fileURLToPath(new URL('..', import.meta.url));
const SEED_FILE = path.join(root, 'config', 'governance.seed.json');
const TARGETS = { evaluationP95Ms: 500, dashboardMs: 2000, timelineMs: 2000 } as const;

function argsOrExit(): PerfArgs {
  try {
    return parseArgs(process.argv.slice(2).filter((a) => a !== '--keep-db'));
  } catch (err) {
    console.error(`perf: ${(err as Error).message}\nusage: npm run perf -- [--dry-run] [--pages] [--agents N] [--rate N] [--duration SECONDS] [--page-repeats N] [--out FILE] [--keep-db]`);
    process.exit(2);
  }
}
const args = argsOrExit();
const keepDb = process.argv.includes('--keep-db');
if (existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = path.join(root, '.local', 'perf');
const resultsPath = args.out ? path.resolve(args.out) : path.join(outDir, `results-${stamp}.json`);
const timingPath = path.join(outDir, `timing-${stamp}.jsonl`);
const tracePath = path.join(outDir, `trace-${stamp}.zip`);

const report = validateConfig(process.env, args);
let fixtures;
try {
  fixtures = fixturesFromSeed(JSON.parse(readFileSync(SEED_FILE, 'utf8')));
} catch (err) {
  report.problems.push(err instanceof PerfConfigError ? err.message : 'the seed file cannot be read');
}
const plan = planWorkload(args);
const perKind = plan.reduce<Record<string, number>>((m, p) => ((m[p.kind] = (m[p.kind] ?? 0) + 1), m), {});
const perAgent = plan.reduce<Record<string, number>>((m, p) => ((m[`agent-${p.agent}`] = (m[`agent-${p.agent}`] ?? 0) + 1), m), {});

if (args.dryRun) {
  console.log(JSON.stringify({
    mode: 'dry-run',
    database: report.database,
    cluster: `${report.host}:${report.port}`,
    server: `127.0.0.1:${PERF_SERVER_PORT}`,
    workload: { agents: args.agents, ratePerSecond: args.ratePerSecond, durationSeconds: args.durationSeconds, requests: plan.length, perKind, perAgent, provider: 'deterministic fake (no network)' },
    pages: args.pages ? { measured: ['dashboard', 'audit timeline'], repeats: args.pageRepeats, tracing: 'Playwright trace, written under .local/perf/' } : 'not requested (add --pages)',
    writes: { results: resultsPath, serverTimings: timingPath, ...(args.pages ? { trace: tracePath } : {}) },
    realRunWouldDo: [`create disposable database ${PERF_DB_NAME}`, 'migrate and seed it with random secrets', 'start the server with PGG_TIMING_LOG', 'send the schedule', 'read the timings', args.pages ? 'measure the pages' : 'skip page loads', `drop ${PERF_DB_NAME}${keepDb ? ' (NOT: --keep-db)' : ''}`],
    targetsNotResults: TARGETS,
    problems: report.problems,
  }, null, 2));
  if (report.problems.length) {
    console.error(`perf dry run: ${report.problems.length} problem(s). Nothing was created or started.`);
    process.exit(1);
  }
  console.log('perf dry run OK: nothing was created, started or connected.');
  process.exit(0);
}

// ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// A real run starts here. Everything above this line is the dry run.
// ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
if (report.problems.length || !fixtures) {
  for (const p of report.problems) console.error(`perf: ${p}`);
  process.exit(1);
}
assertPerfDatabase(PERF_DB_NAME);
delete process.env.DATABASE_URL;
process.env.PGG_DB_NAME = PERF_DB_NAME;
const rand = (n = 24) => randomBytes(n).toString('base64url');
const secrets = { integrationKey: `itk_${rand(32)}`, agentInboundKey: rand(32), digestKey: rand(32), sessionSecret: rand(32), handleSecret: rand(32), passwords: {} as Record<string, string> };
const running: { server?: ChildProcess } = {};
const stopServer = async () => {
  const s = running.server;
  if (!s || s.exitCode !== null) return;
  s.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => { s.kill('SIGKILL'); resolve(); }, 15_000);
    s.once('exit', () => { clearTimeout(t); resolve(); });
  });
};
const admin = async <T>(fn: (c: pg.Client) => Promise<T>): Promise<T> => {
  const c = new pg.Client({ connectionString: dbUrl('pgg_owner', 'postgres') });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
};
process.on('SIGINT', () => { void stopServer().then(() => process.exit(130)); });

console.log(`perf: creating the disposable database ${PERF_DB_NAME}`);
await admin(async (c) => {
  assertPerfDatabase(PERF_DB_NAME);
  await c.query(`DROP DATABASE IF EXISTS ${PERF_DB_NAME} WITH (FORCE)`);
  await c.query(`CREATE DATABASE ${PERF_DB_NAME} OWNER pgg_owner`);
});
await migrateUp({ ownerUrl: dbUrl('pgg_owner', PERF_DB_NAME), migrationsDir: MIGRATIONS_DIR, rolePasswords: { pgg_app: process.env.PGG_APP_PASSWORD, pgg_operator: process.env.PGG_OPERATOR_DB_PASSWORD } });
const documentText = readFileSync(SEED_FILE, 'utf8');
const seed = parseSeed(documentText);
for (const a of seed.accounts) secrets.passwords[a.username] = `Pf!${rand(18)}`;
const operatorDb = createDb(dbUrl('pgg_operator', PERF_DB_NAME), { max: 2 });
const { generation } = await seedEnvironment(operatorDb, { documentText, passwords: secrets.passwords, integrationKey: secrets.integrationKey, operatorId: 'operator-perf' });
await operatorDb.destroy();
mkdirSync(outDir, { recursive: true });

const origin = `http://localhost:${PERF_SERVER_PORT}`;
if (args.pages) {
  console.log('perf: building the web app');
  execFileSync('npm', ['run', 'build', '-w', '@pgg/web'], { cwd: root, stdio: 'ignore' });
}
const env = {
  ...process.env,
  PGG_DB_NAME: PERF_DB_NAME,
  INTEGRATION_KEY: secrets.integrationKey, AGENT_INBOUND_KEY: secrets.agentInboundKey, DIGEST_KEY: secrets.digestKey, SESSION_SECRET: secrets.sessionSecret, REQUESTER_HANDLE_SECRET: secrets.handleSecret,
  PUBLIC_ORIGINS: origin, SERVER_PORT: String(PERF_SERVER_PORT), PGG_SECURE_COOKIES: 'true', PGG_TIMING_LOG: timingPath,
  ...(args.pages ? { WEB_ROOT: path.join(root, 'apps', 'web', 'dist') } : {}),
  // The deterministic default fake provider ALWAYS: no live endpoint or key can reach a performance run, whatever .env holds.
  MODEL_BASE_URL: '', MODEL_NAME: '', MODEL_API_KEY: '',
};
console.log(`perf: starting the server on 127.0.0.1:${PERF_SERVER_PORT}`);
const server = spawn('npx', ['tsx', 'apps/server/src/index.ts'], { cwd: root, env, stdio: 'ignore' });
running.server = server;
async function ready(): Promise<void> {
  for (let i = 0; i < 240; i++) {
    if (server.exitCode !== null) throw new Error('the server exited before it was ready');
    try {
      if ((await fetch(`http://127.0.0.1:${PERF_SERVER_PORT}/healthz`)).ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('the server did not become ready within 60 seconds');
}

let exitCode = 0;
try {
  await ready();
  const appDb = createDb(dbUrl('pgg_app', PERF_DB_NAME), { max: 2 });
  const requesterId = (await appDb.selectFrom('accounts').select('id').where('username', '=', 'demo-requester').executeTakeFirstOrThrow()).id;
  const integrationId = seed.integrations[0]!.id;
  const refs = await Promise.all(Array.from({ length: args.agents }, () => issueRequesterRef(appDb, { accountId: requesterId, integrationId, generation, ttlSeconds: args.durationSeconds + 600 })));
  const target = { host: '127.0.0.1', port: PERF_SERVER_PORT, integrationKey: secrets.integrationKey, refs, fixtures, generation };

  console.log('perf: warm-up (not measured)');
  await runLoad(target, planWorkload({ agents: args.agents, ratePerSecond: args.ratePerSecond, durationSeconds: 2 }), args.agents);
  await new Promise((r) => setTimeout(r, 500));

  console.log(`perf: sending ${plan.length} requests (${args.agents} agents, ${args.ratePerSecond}/s, ${args.durationSeconds}s)`);
  const loadStart = new Date();
  const t0 = performance.now();
  const observations = await runLoad(target, plan, args.agents);
  const load = summarizeLoad(observations, performance.now() - t0);
  await new Promise((r) => setTimeout(r, 500));

  let pages: Record<string, Summary & { samplesMs: number[] }> | undefined;
  if (args.pages) {
    console.log('perf: measuring the dashboard and the audit timeline');
    const refundId = (await appDb.selectFrom('action_requests').select('id').where('action_type', '=', 'TOOL_INVOCATION').orderBy('created_at', 'desc').executeTakeFirstOrThrow()).id;
    pages = await measurePages({ origin, refundId, password: secrets.passwords['demo-admin']!, repeats: args.pageRepeats });
  }
  await appDb.destroy();

  await stopServer(); // closes the timing file
  const timings = parseTimingLog(readFileSync(timingPath, 'utf8').split('\n').filter((l) => { try { return new Date(JSON.parse(l).ts) >= loadStart; } catch { return false; } }).join('\n'));
  const result = {
    measuredAt: new Date().toISOString(),
    host: describeHost(),
    workload: { agents: args.agents, ratePerSecond: args.ratePerSecond, durationSeconds: args.durationSeconds, mix: perKind, provider: 'deterministic fake', database: PERF_DB_NAME },
    clientObserved: load,
    serverTimingsMs: { evaluate: summarize(timings.byName.evaluate), intake_tx: summarize(timings.byName.intake_tx), skippedLines: timings.skipped },
    pagesMs: pages,
    targetsNotResults: TARGETS,
  };
  writeFileSync(resultsPath, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
  printReport(result);
  console.log(`perf: results written to ${resultsPath}${args.pages ? `; trace at ${tracePath} (it holds the session cookie of this disposable run: keep it local, never share or commit it)` : ''}`);
  if (load.failed > 0) exitCode = 1;
} catch (err) {
  console.error(`perf: failed: ${(err as Error).message}`);
  exitCode = 1;
} finally {
  await stopServer();
  if (!keepDb) await admin((c) => { assertPerfDatabase(PERF_DB_NAME); return c.query(`DROP DATABASE IF EXISTS ${PERF_DB_NAME} WITH (FORCE)`); }).catch(() => undefined);
}
process.exit(exitCode);

async function measurePages(o: { origin: string; refundId: string; password: string; repeats: number }) {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: o.origin });
    await context.tracing.start({ snapshots: true, screenshots: false, sources: false });
    const first = await context.newPage();
    await first.goto('/');
    await first.getByLabel('Username').fill('demo-admin');
    await first.getByLabel('Password').fill(o.password);
    await first.getByRole('button', { name: 'Sign in' }).click();
    await first.getByRole('heading', { name: 'Demo console' }).waitFor();
    await first.close();
    const measure = async (hash: string, ready: (p: import('@playwright/test').Page) => Promise<unknown>) => {
      const samples: number[] = [];
      for (let i = 0; i < o.repeats; i++) {
        const page = await context.newPage();
        const t = performance.now();
        await page.goto(`/#${hash}`);
        await ready(page);
        samples.push(performance.now() - t);
        await page.close();
      }
      return { ...summarize(samples), samplesMs: samples.map((s) => Math.round(s * 10) / 10) };
    };
    const dashboard = await measure('/dashboard', async (p) => { await p.locator('h1#dash-h').waitFor(); await p.locator('section.view-section').first().waitFor(); });
    const timeline = await measure(`/requests/${o.refundId}`, async (p) => { await p.locator('h1#tl-h').waitFor(); await p.locator('dl.facts').first().waitFor(); });
    await context.tracing.stop({ path: tracePath });
    return { dashboard, timeline };
  } finally {
    await browser.close();
  }
}

function printReport(r: { serverTimingsMs: { evaluate: Summary; intake_tx: Summary }; clientObserved: ReturnType<typeof summarizeLoad>; pagesMs?: Record<string, Summary> }) {
  const row = (name: string, s: Summary) => `| ${name} | ${s.count} | ${fmt(s.p50)} | ${fmt(s.p95)} | ${fmt(s.p99)} | ${fmt(s.max)} |`;
  console.log(['', '| Measurement (ms) | n | p50 | p95 | p99 | max |', '|---|---|---|---|---|---|',
    row('server: evaluate()', r.serverTimingsMs.evaluate), row('server: intake transaction (includes evaluate())', r.serverTimingsMs.intake_tx), row('client: request to response, all kinds', r.clientObserved.service),
    ...(r.pagesMs ? Object.entries(r.pagesMs).map(([k, s]) => row(`page: ${k}`, s)) : []), '',
    `requests ${r.clientObserved.requests}, succeeded ${r.clientObserved.succeeded}, failed ${r.clientObserved.failed}, achieved ${fmt(r.clientObserved.achievedRatePerSecond)}/s, largest schedule lag ${fmt(r.clientObserved.maxLagMs)} ms`,
    `Targets (NOT results): evaluation p95 < ${TARGETS.evaluationP95Ms} ms; dashboard and timeline < ${TARGETS.dashboardMs} ms.`].join('\n'));
}
