// The parts of the performance harness (task 28, R26, design 10.4, S6 amendment 9) that decide things and compute things, kept apart from the glue in perf.ts so they are tested without a database.
// Nothing here connects to PostgreSQL or starts a process.
import { randomUUID } from 'node:crypto';
import { request as httpRequest, Agent } from 'node:http';
import { cpus, platform, release, totalmem } from 'node:os';
import { uuidv7 } from '@pgg/core';
import type { TimingName } from '../apps/server/src/timing';

/** The only database a performance run may create, fill and drop. Never pgg_dev, pgg_test, pgg_e2e or pgg_reset_check. */
export const PERF_DB_NAME = 'pgg_perf';
export const PERF_SERVER_PORT = 4020;
export class PerfConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PerfConfigError';
  }
}
export function assertPerfDatabase(name: string): void {
  if (name !== PERF_DB_NAME) throw new PerfConfigError(`refused: a performance run uses only the disposable database ${PERF_DB_NAME}, not "${name}" (set PGG_DB_NAME=${PERF_DB_NAME} or leave it unset)`);
}

/** The documented demonstration workload (design 10.4): five concurrent synthetic agents, 10 requests per second in total, 60 seconds, against the deterministic fake provider. */
export const DEFAULTS = { agents: 5, ratePerSecond: 10, durationSeconds: 60, pageRepeats: 10 } as const;
/** Each block of ten requests: six allowed reads, two denied reads, two refund intakes that wait for approval. */
export const MIX_BLOCK = ['READ_ALLOWED', 'READ_ALLOWED', 'READ_DENIED', 'READ_ALLOWED', 'REFUND_INTAKE', 'READ_ALLOWED', 'READ_ALLOWED', 'READ_DENIED', 'READ_ALLOWED', 'REFUND_INTAKE'] as const;
export type RequestKind = (typeof MIX_BLOCK)[number];

export interface PerfArgs {
  dryRun: boolean;
  agents: number;
  ratePerSecond: number;
  durationSeconds: number;
  /** Also measure dashboard and timeline page loads with Playwright. */
  pages: boolean;
  pageRepeats: number;
  /** Where the JSON results are written (default: .local/perf/results-<UTC time>.json). */
  out: string | undefined;
}
const intIn = (name: string, raw: string | undefined, min: number, max: number): number => {
  const n = Number(raw);
  if (raw === undefined || !/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > max) throw new PerfConfigError(`${name} must be a whole number from ${min} to ${max}`);
  return n;
};
export function parseArgs(argv: string[]): PerfArgs {
  const a: PerfArgs = { dryRun: false, agents: DEFAULTS.agents, ratePerSecond: DEFAULTS.ratePerSecond, durationSeconds: DEFAULTS.durationSeconds, pages: false, pageRepeats: DEFAULTS.pageRepeats, out: undefined };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    const value = () => argv[++i];
    switch (flag) {
      case '--dry-run': a.dryRun = true; break;
      case '--pages': a.pages = true; break;
      case '--agents': a.agents = intIn('--agents', value(), 1, 50); break;
      case '--rate': a.ratePerSecond = intIn('--rate', value(), 1, 200); break;
      case '--duration': a.durationSeconds = intIn('--duration', value(), 1, 600); break;
      case '--page-repeats': a.pageRepeats = intIn('--page-repeats', value(), 1, 100); break;
      case '--out': a.out = value(); if (!a.out) throw new PerfConfigError('--out needs a file name'); break;
      default: throw new PerfConfigError(`unknown argument: ${flag}`);
    }
  }
  return a;
}

/** Names the variables a real run needs. Values are never read into the report. */
export const REQUIRED_ENV = ['PGG_OWNER_PASSWORD', 'PGG_APP_PASSWORD', 'PGG_OPERATOR_DB_PASSWORD'] as const;
export interface ConfigReport {
  problems: string[];
  /** Always pgg_perf. */
  database: string;
  host: string;
  port: string;
}
/** Everything that can be checked without a connection: that no variable can redirect the run away from pgg_perf, a loopback host, the variables that must exist (by name), and a workload that fits the machine's limits. */
export function validateConfig(env: NodeJS.ProcessEnv, args: PerfArgs): ConfigReport {
  const problems: string[] = [];
  // The target is ALWAYS pgg_perf. PGG_DB_NAME is deliberately not read: .env sets it to the development database, and a performance run must never inherit that.
  const database = PERF_DB_NAME;
  assertPerfDatabase(database);
  if (env.DATABASE_URL) problems.push('refused: DATABASE_URL is set and could redirect the run to another database; unset it');
  for (const v of ['PGSERVICE', 'PGSERVICEFILE', 'PGDATABASE', 'PGHOST', 'PGPORT']) if (env[v]) problems.push(`refused: ${v} is set and could redirect the run; unset it`);
  const host = env.PGG_DB_HOST ?? '127.0.0.1';
  const port = env.PGG_DB_PORT ?? '55432';
  if (host !== '127.0.0.1' && host !== 'localhost') problems.push(`refused: a performance run only uses a local database cluster, not ${host}`);
  for (const name of REQUIRED_ENV) if (!env[name]) problems.push(`${name} is not set (run \`npm run gen:secrets\`)`);
  if (args.agents > args.ratePerSecond) problems.push('--agents cannot exceed --rate: every agent sends at least one request per second');
  if (env.PGG_TIMING_LOG) problems.push('PGG_TIMING_LOG is set in the environment: the run chooses its own timing file; unset it');
  return { problems, database, host, port };
}

export interface PlannedRequest {
  index: number;
  /** Milliseconds after the start of the run when this request is due. */
  atMs: number;
  agent: number;
  kind: RequestKind;
}
/**
 * The schedule: `rate` requests per second for `duration` seconds, evenly spaced, dealt to the agents in turn, the kinds following MIX_BLOCK. It is open-loop: a slow response does not delay the
 * next request, so a slow server shows up as latency and not as a lower rate.
 */
export function planWorkload(args: Pick<PerfArgs, 'agents' | 'ratePerSecond' | 'durationSeconds'>): PlannedRequest[] {
  const total = args.ratePerSecond * args.durationSeconds;
  const gap = 1000 / args.ratePerSecond;
  return Array.from({ length: total }, (_, index) => ({ index, atMs: Math.round(index * gap), agent: index % args.agents, kind: MIX_BLOCK[index % MIX_BLOCK.length]! }));
}

/** Nearest-rank percentile of an ascending list (p in 0..100). Empty list gives NaN: no number is invented. */
export function percentile(sortedAscending: number[], p: number): number {
  if (sortedAscending.length === 0) return Number.NaN;
  const rank = Math.max(1, Math.ceil((p / 100) * sortedAscending.length));
  return sortedAscending[Math.min(rank, sortedAscending.length) - 1]!;
}
export interface Summary {
  count: number;
  min: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}
export function summarize(values: number[]): Summary {
  const v = [...values].sort((a, b) => a - b);
  const sum = v.reduce((s, x) => s + x, 0);
  return { count: v.length, min: v[0] ?? Number.NaN, mean: v.length ? sum / v.length : Number.NaN, p50: percentile(v, 50), p95: percentile(v, 95), p99: percentile(v, 99), max: v[v.length - 1] ?? Number.NaN };
}

/** Reads the server's timing file: one JSON line per step. A line that is not exactly {ts, name, ms} with a known name is counted and skipped, never guessed at. */
export function parseTimingLog(text: string): { byName: Record<TimingName, number[]>; skipped: number } {
  const byName: Record<TimingName, number[]> = { evaluate: [], intake_tx: [] };
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line) as { ts?: unknown; name?: unknown; ms?: unknown };
      if (typeof o.ts === 'string' && (o.name === 'evaluate' || o.name === 'intake_tx') && typeof o.ms === 'number' && Number.isFinite(o.ms) && o.ms >= 0) byName[o.name].push(o.ms);
      else skipped++;
    } catch {
      skipped++;
    }
  }
  return { byName, skipped };
}

/** The seeded entities the workload names, read from the seed file so the harness cannot drift from it. */
export interface WorkloadFixtures {
  agentVersion: string;
  environment: string;
  purpose: string;
  ticketDataset: { id: string; version: string; fields: string[] };
  hrDataset: { id: string; version: string };
  refundTool: { id: string; version: string };
}
export function fixturesFromSeed(seed: any): WorkloadFixtures {
  const agent = seed.agents?.[0];
  const dataset = (name: string) => seed.datasets?.find((d: any) => d.name === name);
  const tickets = dataset('support_tickets_demo');
  const hr = dataset('hr_records_demo');
  const tool = seed.tools?.find((t: any) => t.name === 'refund_request_tool');
  const perm = seed.permissions?.find((p: any) => p.resource_id === tickets?.id && p.operation === 'READ');
  if (!agent || !tickets || !hr || !tool || !perm) throw new PerfConfigError('the seed file does not contain the agent, datasets, tool and permission the workload needs');
  return {
    agentVersion: agent.version,
    environment: agent.environment,
    purpose: agent.approved_purpose,
    ticketDataset: { id: tickets.id, version: tickets.version, fields: perm.allowed_fields },
    hrDataset: { id: hr.id, version: hr.version },
    refundTool: { id: tool.id, version: tool.version },
  };
}

/** One Gateway request body of the given kind. Every call has its own Idempotency Key and Correlation ID. Synthetic values only. */
export function requestBody(kind: RequestKind, f: WorkloadFixtures, generation: string): Record<string, unknown> {
  const common = {
    agent_version: f.agentVersion,
    declared_purpose: f.purpose,
    environment: f.environment,
    idempotency_key: uuidv7().replaceAll('-', ''),
    environment_generation: generation,
    correlation_id: randomUUID(),
    request_timestamp: new Date().toISOString(),
  };
  if (kind === 'REFUND_INTAKE') {
    return { ...common, action_type: 'TOOL_INVOCATION', resource_type: 'TOOL', resource_id: f.refundTool.id, resource_version: f.refundTool.version, operation: 'FINANCIAL', requested_fields: [], params: { amount_minor: '1250', currency: 'GBP', target_id: 'TCK-1042' } };
  }
  if (kind === 'READ_DENIED') {
    return { ...common, action_type: 'DATA_ACCESS', resource_type: 'DATASET', resource_id: f.hrDataset.id, resource_version: f.hrDataset.version, operation: 'READ', requested_fields: ['employee_id'], params: {} };
  }
  return { ...common, action_type: 'DATA_ACCESS', resource_type: 'DATASET', resource_id: f.ticketDataset.id, resource_version: f.ticketDataset.version, operation: 'READ', requested_fields: f.ticketDataset.fields, params: {} };
}

export interface LoadTarget {
  host: string;
  port: number;
  integrationKey: string;
  /** One requester session reference per agent. */
  refs: string[];
  fixtures: WorkloadFixtures;
  generation: string;
}
export interface Observation {
  index: number;
  agent: number;
  kind: RequestKind;
  /** HTTP status, or 0 when the connection failed. */
  status: number;
  /** Milliseconds from the moment the request was sent to the end of its response. */
  serviceMs: number;
  /** How late the request was sent against its schedule. A large lag means the load generator, not the server, was the bottleneck. */
  lagMs: number;
  /** The Gateway's own verdict (decision, or status for an incomplete one), never any response text. */
  verdict: string;
}
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Sends one request and measures it. The response body is read only to find the verdict and is discarded. */
function send(target: LoadTarget, agentSocket: Agent, plan: PlannedRequest, startedAt: number): Promise<Observation> {
  const body = JSON.stringify(requestBody(plan.kind, target.fixtures, target.generation));
  const sentAt = performance.now();
  return new Promise((resolve) => {
    const done = (status: number, verdict: string) => resolve({ index: plan.index, agent: plan.agent, kind: plan.kind, status, serviceMs: performance.now() - sentAt, lagMs: sentAt - startedAt - plan.atMs, verdict });
    const req = httpRequest(
      {
        host: target.host, port: target.port, method: 'POST', path: '/gw/v1/actions', agent: agentSocket,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), authorization: `Bearer ${target.integrationKey}`, 'x-pgg-requester-session': target.refs[plan.agent]! },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          let verdict = 'unparsed';
          try {
            const j = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { decision?: string; status?: string; error?: string };
            verdict = j.decision ?? j.status ?? j.error ?? 'unknown';
          } catch { /* keep "unparsed" */ }
          done(res.statusCode ?? 0, verdict);
        });
      },
    );
    req.on('error', () => done(0, 'connection_error'));
    req.setTimeout(30_000, () => req.destroy());
    req.end(body);
  });
}

/** Runs the schedule against a live server and returns one observation per planned request. Each agent has its own keep-alive connection pool. */
export async function runLoad(target: LoadTarget, plan: PlannedRequest[], agents: number): Promise<Observation[]> {
  const sockets = Array.from({ length: agents }, () => new Agent({ keepAlive: true, maxSockets: 4 }));
  const startedAt = performance.now();
  const pending: Promise<Observation>[] = [];
  try {
    for (const p of plan) {
      const wait = p.atMs - (performance.now() - startedAt);
      if (wait > 0) await pause(wait);
      pending.push(send(target, sockets[p.agent]!, p, startedAt));
    }
    return await Promise.all(pending);
  } finally {
    for (const s of sockets) s.destroy();
  }
}

export interface RunReport {
  requests: number;
  succeeded: number;
  failed: number;
  byKind: Record<string, { count: number; verdicts: Record<string, number>; service: Summary }>;
  service: Summary;
  maxLagMs: number;
  achievedRatePerSecond: number;
}
export function summarizeLoad(obs: Observation[], elapsedMs: number): RunReport {
  const ok = obs.filter((o) => o.status >= 200 && o.status < 300);
  const byKind: RunReport['byKind'] = {};
  for (const kind of new Set(obs.map((o) => o.kind))) {
    const of = obs.filter((o) => o.kind === kind);
    const verdicts: Record<string, number> = {};
    for (const o of of) verdicts[`${o.status} ${o.verdict}`] = (verdicts[`${o.status} ${o.verdict}`] ?? 0) + 1;
    byKind[kind] = { count: of.length, verdicts, service: summarize(of.map((o) => o.serviceMs)) };
  }
  return {
    requests: obs.length,
    succeeded: ok.length,
    failed: obs.length - ok.length,
    byKind,
    service: summarize(obs.map((o) => o.serviceMs)),
    maxLagMs: obs.reduce((m, o) => Math.max(m, o.lagMs), 0),
    achievedRatePerSecond: elapsedMs > 0 ? (obs.length / elapsedMs) * 1000 : Number.NaN,
  };
}

/** The machine the numbers came from. EVALUATION.md states it next to every measurement. */
export function describeHost() {
  const c = cpus();
  return { platform: `${platform()} ${release()}`, cpu: c[0]?.model ?? 'unknown', cores: c.length, memoryGiB: Math.round((totalmem() / 1024 ** 3) * 10) / 10, node: process.version };
}
export const fmt = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : 'n/a');
