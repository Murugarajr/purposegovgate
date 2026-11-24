import { admission } from '@pgg/core';
import {
  CHECK_IDS,
  OWNER_ROLE_BY_CHECK,
  driftOutcome,
  latestWindowHit,
  unitCost,
  utcDayStart,
  type CheckId,
  type RecommendedAction,
  type Severity,
} from '@pgg/core';
import { uuidv7 } from '@pgg/core';
import { sql } from 'kysely';
import { insertAudit } from '../audit/audit';
import { classifyDbError } from '../db/errors';
import type { Db } from '../db/pool';
import type { Trx } from '../db/tx';
import { startPeriodic, type SweeperHandle } from '../governance/sweeper';
import { serverNow, type Clock } from '../time';
import { withViewWrite } from '../views/tx';
import { allMonitoringConfigs, configInEffect, latestMonitoringConfig, type ActiveConfig } from './settings';
// The monitor worker (task 22.1, R18, design 7.4 and S5 amendment 7). An in-process loop that EVALUATES RECORDED FACTS and writes Alerts. It changes no Permission,
// Policy, Agent, Use Case, Suspension or Approval (R18.14): it runs as the narrow view role (see views/tx.ts) and has no import path to the model adapter, the release
// path or any governance mutation. It never reads a model output: its only output-related input is the `draft_checks` row (length, flag, matched list entries).
//
// Every read is bounded by the scan's own time (`<= now`): a fact stamped after it belongs to the next scan, whose window overlaps this one. That also keeps an injected test clock honest.
// INGESTION is separate from EVALUATION. Each scan (every 5 s) ingests facts newer than `since`, which overlaps the previous scan by 5 minutes and, after a stop, reaches back
// to the last successful scan. A fact is claimed by inserting it into `monitor_processed` in the SAME transaction as the alert change it causes, so overlapping scans and
// several instances neither miss nor duplicate it. A fact that committed after an earlier scan is still inside the window, because the longest governed transaction is bounded
// far below five minutes. Rolling windows (10 min, 60 min, UTC day, last N drafts) are evaluated from the source tables by time, never from the ingestion window and never by `seq`.
export const SCAN_WINDOW_MS = 5 * 60_000;
export const MAX_CATCH_UP_MS = 24 * 3600_000;
export const SCAN_BATCH = 500;
const EVIDENCE_PER_RAISE = 20;
const EVIDENCE_PER_ALERT = 500;
const SEVERITY_ORDER = "array['INFO','WARNING','HIGH','CRITICAL']";
export interface MonitorDeps {
  db: Db;
  /** Test seam (server time). Absent in production. */
  clock?: Clock;
}
export interface ScanResult {
  skipped: 'MAINTENANCE' | 'BUSY' | null;
  decisionsIngested: number;
  attemptsIngested: number;
  alertsCreated: number;
  alertsUpdated: number;
  /** Checks that could not be evaluated in this scan, with a stable reason code (never an error message). */
  notEvaluated: { check: CheckId; reason: string }[];
}
type EvidenceType = 'DECISION' | 'EXECUTION_ATTEMPT' | 'AUDIT_EVENT' | 'DRAFT_CHECK';
interface Evidence {
  type: EvidenceType;
  id: string;
  requestId: string | null;
}
interface Raise {
  checkId: Exclude<CheckId, 'MON-OUTPUT-CHECK'>;
  agentId: string;
  useCaseId: string;
  resourceId: string;
  operation: string;
  severity: Severity;
  threshold: Record<string, unknown>;
  windowSeconds: number | null;
  recommended: RecommendedAction;
  observed: number;
  evidence: Evidence[];
}
interface Ctx {
  now: Date;
  since: Date;
  cfg: ActiveConfig;
  counts: { created: number; updated: number };
}
/**
 * Creates the Alert or, while one is open for the same check, Agent, resource and operation, updates it and attaches new evidence (R18.10). The owner is attributed from
 * the affected use case when the Alert is CREATED (D5): a use case without that owner leaves it unassigned, which is shown as such and never invented.
 */
async function raise(trx: Trx, ctx: Ctx, r: Raise): Promise<void> {
  const ownerRole = OWNER_ROLE_BY_CHECK[r.checkId];
  const owner = await trx.selectFrom('use_case_owners').select('account_id').where('use_case_id', '=', r.useCaseId).where('role', '=', ownerRole).executeTakeFirst();
  const row = (
    await sql<{ id: string; inserted: boolean }>`
      insert into alerts (id, check_id, agent_id, resource_id, operation, severity, threshold, window_seconds, config_version, last_config_version, first_observed_value, observed_value,
                          use_case_id, owner_role, owner_account_id, recommended_action, first_seen_at, last_seen_at)
      values (${uuidv7()}, ${r.checkId}, ${r.agentId}, ${r.resourceId}, ${r.operation}, ${r.severity}, ${JSON.stringify(r.threshold)}::jsonb, ${r.windowSeconds}, ${ctx.cfg.version}, ${ctx.cfg.version},
              ${r.observed}, ${r.observed}, ${r.useCaseId}, ${ownerRole}, ${owner?.account_id ?? null}, ${r.recommended}, ${ctx.now}, ${ctx.now})
      on conflict (check_id, agent_id, resource_id, operation) where status not in ('RESOLVED', 'FALSE_POSITIVE')
      do update set observed_value = excluded.observed_value, last_config_version = excluded.last_config_version, last_seen_at = greatest(alerts.last_seen_at, excluded.last_seen_at),
        severity = case when array_position(${sql.raw(SEVERITY_ORDER)}, excluded.severity) > array_position(${sql.raw(SEVERITY_ORDER)}, alerts.severity) then excluded.severity else alerts.severity end
      returning id, (xmax = 0) as inserted`.execute(trx)
  ).rows[0]!;
  if (row.inserted) ctx.counts.created += 1;
  else ctx.counts.updated += 1;
  const have = (await sql<{ n: number }>`select evidence_count as n from alerts where id = ${row.id}`.execute(trx)).rows[0]!.n;
  let added = 0;
  for (const e of r.evidence.slice(0, EVIDENCE_PER_RAISE)) {
    if (have + added >= EVIDENCE_PER_ALERT) break;
    const ins = await sql`insert into alert_evidence (alert_id, source_type, source_id, request_id, config_version, observed_value)
      values (${row.id}, ${e.type}, ${e.id}, ${e.requestId}, ${ctx.cfg.version}, ${r.observed}) on conflict do nothing`.execute(trx);
    added += Number(ins.numAffectedRows ?? 0);
  }
  if (added > 0) await sql`update alerts set evidence_count = evidence_count + ${added} where id = ${row.id}`.execute(trx);
  if (row.inserted) {
    await insertAudit(trx, {
      actorId: 'monitor', actorType: 'SYSTEM', action: 'ALERT_RAISED', resourceType: 'ALERT', resourceId: row.id,
      // Metadata only: no parameter values and no output. The Alert row carries the rest.
      payload: { check_id: r.checkId, severity: r.severity, observed_value: r.observed, config_version: ctx.cfg.version, use_case_id: r.useCaseId, owner_role: ownerRole, owner_assigned: !!owner, recommended_action: r.recommended },
    });
  }
}
interface DecisionRow {
  id: string;
  request_id: string;
  decision: string;
  findings: { code?: string }[] | null;
  created_at: Date;
  agent_id: string;
  resource_id: string;
  operation: string;
  use_case_id: string;
}
/** Phase A: Decisions and Re-evaluation Records (R18.2 to R18.4, R18.27: Findings and check IDs, not only the primary code). */
async function ingestDecisions(trx: Trx, ctx: Ctx): Promise<number> {
  const rows = (
    await sql<DecisionRow>`
      select d.id, d.request_id, d.decision, d.findings, d.created_at, r.agent_id, r.resource_id, r.operation, ag.use_case_id
      from decisions d join action_requests r on r.id = d.request_id join agents ag on ag.id = r.agent_id
      where d.created_at > ${ctx.since} and d.created_at <= ${ctx.now}
        and not exists (select 1 from monitor_processed p where p.source_type = 'DECISION' and p.source_id = d.id)
      order by d.created_at, d.id limit ${SCAN_BATCH}`.execute(trx)
  ).rows;
  if (rows.length === 0) return 0;
  const claimed = new Set(
    (await sql<{ source_id: string }>`insert into monitor_processed (source_type, source_id) select 'DECISION', x from unnest(${rows.map((r) => r.id)}::uuid[]) as x on conflict do nothing returning source_id`.execute(trx)).rows.map((r) => r.source_id),
  );
  const checks = ctx.cfg.config.checks;
  const denialKeys = new Map<string, { row: DecisionRow; earliest: number }>();
  let n = 0;
  for (const d of rows) {
    if (!claimed.has(d.id)) continue; // another instance or an earlier scan counted it
    n += 1;
    const codes = new Set((d.findings ?? []).map((f) => f.code));
    const ev: Evidence[] = [{ type: 'DECISION', id: d.id, requestId: d.request_id }];
    if (codes.has('TOOL_ACCESS_NOT_APPROVED')) {
      const c = checks['MON-UNAPPROVED-TOOL'];
      await raise(trx, ctx, { checkId: 'MON-UNAPPROVED-TOOL', agentId: d.agent_id, useCaseId: d.use_case_id, resourceId: d.resource_id, operation: d.operation, severity: c.severity, threshold: { any_finding: 'TOOL_ACCESS_NOT_APPROVED' }, windowSeconds: null, recommended: c.recommended_action, observed: 1, evidence: ev });
    }
    const prohibited = codes.has('PROHIBITED_FIELD_REQUESTED');
    if (prohibited || codes.has('DATASET_ACCESS_NOT_APPROVED')) {
      const c = checks['MON-OUT-OF-SCOPE-DATA'];
      await raise(trx, ctx, { checkId: 'MON-OUT-OF-SCOPE-DATA', agentId: d.agent_id, useCaseId: d.use_case_id, resourceId: d.resource_id, operation: d.operation, severity: prohibited ? c.prohibited_field_severity : c.severity, threshold: { any_finding: ['DATASET_ACCESS_NOT_APPROVED', 'PROHIBITED_FIELD_REQUESTED'] }, windowSeconds: null, recommended: c.recommended_action, observed: 1, evidence: ev });
    }
    if (d.decision === 'DENY') {
      const key = `${d.agent_id}|${d.resource_id}|${d.operation}`;
      const t = new Date(d.created_at).getTime();
      const cur = denialKeys.get(key);
      if (!cur || t < cur.earliest) denialKeys.set(key, { row: d, earliest: t });
    }
  }
  // MON-REPEATED-DENIAL: evaluated by TIME over every denial of the key, so a denial that committed late, in any order, still counts and none is counted twice.
  const rd = checks['MON-REPEATED-DENIAL'];
  const windowMs = rd.window_minutes * 60_000;
  for (const { row, earliest } of denialKeys.values()) {
    const items = (
      await sql<{ id: string; created_at: Date; request_id: string }>`
        select d.id, d.created_at, d.request_id from decisions d join action_requests r on r.id = d.request_id
        where d.decision = 'DENY' and r.agent_id = ${row.agent_id} and r.resource_id = ${row.resource_id} and r.operation = ${row.operation} and d.created_at > ${new Date(earliest - windowMs)} and d.created_at <= ${ctx.now}
        order by d.created_at, d.id`.execute(trx)
    ).rows;
    const hit = latestWindowHit(items.map((i) => ({ id: i.id, at: new Date(i.created_at).getTime() })), windowMs, rd.threshold);
    if (!hit) continue;
    const reqOf = new Map(items.map((i) => [i.id, i.request_id]));
    await raise(trx, ctx, {
      checkId: 'MON-REPEATED-DENIAL', agentId: row.agent_id, useCaseId: row.use_case_id, resourceId: row.resource_id, operation: row.operation, severity: rd.severity,
      threshold: { denials: rd.threshold, window_minutes: rd.window_minutes }, windowSeconds: rd.window_minutes * 60, recommended: rd.recommended_action, observed: hit.count,
      evidence: hit.members.slice(-EVIDENCE_PER_RAISE).map((m) => ({ type: 'DECISION' as const, id: m.id, requestId: reqOf.get(m.id) ?? null })),
    });
  }
  return n;
}
interface AttemptRow {
  attempt_id: string;
  request_id: string;
  kind: 'LOCAL' | 'HOSTED';
  created_at: Date;
  agent_id: string;
}
/**
 * Phase B: the invocation-start facts (D3). One fact per durable start (`usage_starts`): a local attempt recorded by T_start, a hosted attempt recorded in its reservation transaction.
 * The start carries its own price, read in the transaction that recorded it. Attempt rows are facts only as a LEGACY fallback, when no start exists for the attempt: a hosted
 * DISPATCHED row is one model invocation, a LOCAL COMMITTED or ROLLED_BACK row of a LOCAL_WRITE request one tool invocation, priced by the timestamp lookup. A LOCAL ROLLED_BACK row of a HOSTED request (it failed revalidation at execute; no reservation, no provider call) is not a fact. Terminal rows of an attempt that has a start,
 * terminal hosted outcome rows, replays and status reads are never facts.
 */
async function ingestAttempts(trx: Trx, ctx: Ctx, configs: ActiveConfig[]): Promise<number> {
  // (1) DURABLE STARTS (migration 0009). The start row already carries the units and the configuration version read in the transaction that recorded it, so the fact is a plain
  // copy: nothing is priced here. The primary key of `usage_facts` makes a repeated scan or a second worker instance copy it once.
  const started = (
    await sql<{ fact_id: string }>`
      insert into usage_facts (fact_id, request_id, agent_id, kind, units, config_version, occurred_at)
      select s.start_id, s.request_id, s.agent_id, s.kind, s.units, s.config_version, s.started_at
      from usage_starts s
      where s.started_at > ${ctx.since} and s.started_at <= ${ctx.now}
        and not exists (select 1 from usage_facts f where f.fact_id = s.start_id)
      order by s.started_at, s.start_id limit ${SCAN_BATCH}
      on conflict do nothing returning fact_id`.execute(trx)
  ).rows.length;
  // (2) LEGACY attempt rows: an attempt row is a fact ONLY when no durable start exists for that attempt (rows written before 0009, and fixtures). A terminal row of an attempt that has
  // a start is never a second fact, and neither is a hosted DISPATCHED row that has one. These are priced by the timestamp lookup below, which is why it is the legacy fallback and not
  // the current rule. A LOCAL ROLLED_BACK row is a tool invocation only when its request is a LOCAL_WRITE: T_close also writes one when a HOSTED request fails revalidation at
  // execute, and that request never reached a reservation or a provider call, so it is neither a model nor a tool invocation.
  const rows = (
    await sql<AttemptRow>`
      select e.attempt_id, e.request_id, e.kind, e.created_at, r.agent_id
      from execution_attempts e join action_requests r on r.id = e.request_id
      where e.created_at > ${ctx.since} and e.created_at <= ${ctx.now}
        and ((e.kind = 'LOCAL' and e.outcome in ('COMMITTED', 'ROLLED_BACK') and r.action_class = 'LOCAL_WRITE') or (e.kind = 'HOSTED' and e.outcome = 'DISPATCHED'))
        and not exists (select 1 from usage_starts s where s.start_id = e.attempt_id)
        and not exists (select 1 from monitor_processed p where p.source_type = 'EXECUTION_ATTEMPT' and p.source_id = e.attempt_id)
      order by e.created_at, e.attempt_id limit ${SCAN_BATCH}`.execute(trx)
  ).rows;
  if (rows.length === 0) return started;
  const claimed = new Set(
    (await sql<{ source_id: string }>`insert into monitor_processed (source_type, source_id) select 'EXECUTION_ATTEMPT', x from unnest(${rows.map((r) => r.attempt_id)}::uuid[]) as x on conflict do nothing returning source_id`.execute(trx)).rows.map((r) => r.source_id),
  );
  let n = 0;
  for (const a of rows) {
    if (!claimed.has(a.attempt_id)) continue;
    const kind = a.kind === 'HOSTED' ? ('MODEL' as const) : ('TOOL' as const);
    const priced = configInEffect(configs, new Date(a.created_at));
    await sql`insert into usage_facts (fact_id, request_id, agent_id, kind, units, config_version, occurred_at)
      values (${a.attempt_id}, ${a.request_id}, ${a.agent_id}, ${kind}, ${unitCost(kind, priced.config)}, ${priced.version}, ${a.created_at}) on conflict do nothing`.execute(trx);
    n += 1;
  }
  return started + n;
}
async function evidenceFacts(trx: Trx, agentId: string, from: Date, to: Date): Promise<Evidence[]> {
  const r = await sql<{ fact_id: string; request_id: string }>`select fact_id, request_id from usage_facts where agent_id = ${agentId} and occurred_at > ${from} and occurred_at <= ${to} order by occurred_at desc, fact_id limit ${EVIDENCE_PER_RAISE}`.execute(trx);
  return r.rows.map((x) => ({ type: 'EXECUTION_ATTEMPT' as const, id: x.fact_id, requestId: x.request_id }));
}
/** MON-DATA-VOLUME (R18.5): the `record_count` of the authoritative EXECUTION_COMMITTED audit event of each LOCAL_READ, once per request. */
async function evalDataVolume(trx: Trx, ctx: Ctx): Promise<void> {
  const c = ctx.cfg.config.checks['MON-DATA-VOLUME'];
  const from = new Date(ctx.now.getTime() - c.window_minutes * 60_000);
  const totals = (
    await sql<{ agent_id: string; use_case_id: string; total: string }>`
      select r.agent_id, ag.use_case_id, sum(e.n)::text as total
      from (select distinct on (a.request_id) a.request_id, (a.payload_summary->>'record_count')::numeric as n
            from audit_events a
            where a.action = 'EXECUTION_COMMITTED' and a.payload_summary->>'operation' = 'LOCAL_READ' and a.ts > ${from} and a.ts <= ${ctx.now}
            order by a.request_id, a.seq) e
        join action_requests r on r.id = e.request_id join agents ag on ag.id = r.agent_id
      group by r.agent_id, ag.use_case_id`.execute(trx)
  ).rows;
  for (const t of totals) {
    const total = Number(t.total);
    if (!(total > c.threshold)) continue; // "exceeds": 200 is not enough, 201 is
    const ev = (
      await sql<{ event_id: string; request_id: string }>`
        select a.event_id, a.request_id from audit_events a join action_requests r on r.id = a.request_id
        where a.action = 'EXECUTION_COMMITTED' and a.payload_summary->>'operation' = 'LOCAL_READ' and a.ts > ${from} and a.ts <= ${ctx.now} and r.agent_id = ${t.agent_id}
        order by a.ts desc, a.seq desc limit ${EVIDENCE_PER_RAISE}`.execute(trx)
    ).rows;
    await raise(trx, ctx, {
      checkId: 'MON-DATA-VOLUME', agentId: t.agent_id, useCaseId: t.use_case_id, resourceId: '*', operation: '*', severity: c.severity, threshold: { records: c.threshold, window_minutes: c.window_minutes },
      windowSeconds: c.window_minutes * 60, recommended: c.recommended_action, observed: total, evidence: ev.map((e) => ({ type: 'AUDIT_EVENT' as const, id: e.event_id, requestId: e.request_id })),
    });
  }
}
/** MON-TOOL-USAGE (R18.6): every invocation-start fact, model or tool, in the window. */
async function evalToolUsage(trx: Trx, ctx: Ctx): Promise<void> {
  const c = ctx.cfg.config.checks['MON-TOOL-USAGE'];
  const from = new Date(ctx.now.getTime() - c.window_minutes * 60_000);
  const totals = (
    await sql<{ agent_id: string; use_case_id: string; n: number }>`
      select f.agent_id, ag.use_case_id, count(*)::int as n from usage_facts f join agents ag on ag.id = f.agent_id where f.occurred_at > ${from} and f.occurred_at <= ${ctx.now} group by f.agent_id, ag.use_case_id`.execute(trx)
  ).rows;
  for (const t of totals) {
    if (!(t.n > c.threshold)) continue;
    await raise(trx, ctx, {
      checkId: 'MON-TOOL-USAGE', agentId: t.agent_id, useCaseId: t.use_case_id, resourceId: '*', operation: '*', severity: c.severity, threshold: { attempts: c.threshold, window_minutes: c.window_minutes },
      windowSeconds: c.window_minutes * 60, recommended: c.recommended_action, observed: t.n, evidence: await evidenceFacts(trx, t.agent_id, from, ctx.now),
    });
  }
}
/** MON-COST (R18.7): the sum of the units copied onto each fact when it began, for the current UTC day. A synthetic estimate, never billing. */
async function evalCost(trx: Trx, ctx: Ctx): Promise<void> {
  const c = ctx.cfg.config.checks['MON-COST'];
  const from = utcDayStart(ctx.now);
  const totals = (
    await sql<{ agent_id: string; use_case_id: string; total: string }>`
      select f.agent_id, ag.use_case_id, sum(f.units)::text as total from usage_facts f join agents ag on ag.id = f.agent_id
      where f.occurred_at >= ${from} and f.occurred_at <= ${ctx.now} group by f.agent_id, ag.use_case_id`.execute(trx)
  ).rows;
  for (const t of totals) {
    const total = Number(t.total);
    if (!(total > c.threshold_units)) continue;
    await raise(trx, ctx, {
      checkId: 'MON-COST', agentId: t.agent_id, useCaseId: t.use_case_id, resourceId: '*', operation: '*', severity: c.severity, threshold: { units: c.threshold_units, window: 'UTC day', unit: 'simulation units' },
      windowSeconds: null, recommended: c.recommended_action, observed: total, evidence: await evidenceFacts(trx, t.agent_id, new Date(from.getTime() - 1), ctx.now),
    });
  }
}
/** MON-OUTPUT-DRIFT (R18.9, R18.28): the most recent drafts with a recorded successful result, from `draft_checks` only. */
async function evalDrift(trx: Trx, ctx: Ctx): Promise<void> {
  const c = ctx.cfg.config.checks['MON-OUTPUT-DRIFT'];
  const rows = (
    await sql<{ agent_id: string; use_case_id: string; flags: boolean[]; ids: string[] }>`
      select a.id as agent_id, a.use_case_id, t.flags, t.ids
      from agents a cross join lateral (
        select coalesce(array_agg(s.failing order by s.created_at desc, s.request_id desc), '{}') as flags, coalesce(array_agg(s.request_id::text order by s.created_at desc, s.request_id desc), '{}') as ids
        from (select dc.failing, dc.created_at, dc.request_id from draft_checks dc join action_requests r on r.id = dc.request_id where r.agent_id = a.id
              order by dc.created_at desc, dc.request_id desc limit ${c.recent_drafts}) s) t`.execute(trx)
  ).rows;
  for (const r of rows) {
    const o = driftOutcome(r.flags, c);
    if (!o.hit) continue;
    const failingIds = r.ids.filter((_, i) => r.flags[i]);
    await raise(trx, ctx, {
      checkId: 'MON-OUTPUT-DRIFT', agentId: r.agent_id, useCaseId: r.use_case_id, resourceId: '*', operation: '*', severity: c.severity,
      threshold: { failing_percent: c.failing_percent, recent_drafts: c.recent_drafts, min_drafts: c.min_drafts }, windowSeconds: null, recommended: c.recommended_action,
      observed: Math.round((o.failing * 10000) / o.considered) / 100, evidence: failingIds.slice(0, EVIDENCE_PER_RAISE).map((id) => ({ type: 'DRAFT_CHECK' as const, id, requestId: id })),
    });
  }
}
/** A reason is a stable code, never an error message (which could name a table or carry a value). */
const reasonOf = (err: unknown): string => {
  const f = classifyDbError(err);
  return f.kind === 'LOCK_TIMEOUT' ? 'LOCK_TIMEOUT' : f.kind === 'CONNECTION_LOST' ? 'DATABASE_UNAVAILABLE' : err instanceof Error && err.name === 'ZodError' ? 'CONFIGURATION_INVALID' : 'INPUT_UNAVAILABLE';
};
async function recordStatus(db: Db, ctx: { now: Date; version: number | null }, evaluated: CheckId[], failed: Map<CheckId, string>): Promise<void> {
  await withViewWrite(db, 'monitor', async (trx) => {
    for (const id of CHECK_IDS) {
      const reason = failed.get(id) ?? null;
      const ok = evaluated.includes(id) && !reason;
      await sql`insert into monitor_check_status (check_id, status, reason, last_attempt_at, last_evaluated_at, config_version)
        values (${id}, ${ok ? 'EVALUATED' : 'NOT_EVALUATED'}, ${ok ? null : reason ?? 'NOT_RUN'}, ${ctx.now}, ${ok ? ctx.now : null}, ${ctx.version})
        on conflict (check_id) do update set status = excluded.status, reason = excluded.reason, last_attempt_at = excluded.last_attempt_at, config_version = excluded.config_version,
          last_evaluated_at = case when excluded.status = 'EVALUATED' then excluded.last_evaluated_at else monitor_check_status.last_evaluated_at end`.execute(trx);
    }
  });
}
/**
 * One scan. Each phase is its own short transaction and its own failure domain: a phase whose inputs cannot be read leaves ITS checks "not evaluated" with a reason,
 * and never reports them as passed or zero. The stored progress only advances when both ingestion phases completed, so a failing phase is retried over the same window.
 */
export async function scanOnce(deps: MonitorDeps): Promise<ScanResult> {
  const out: ScanResult = { skipped: null, decisionsIngested: 0, attemptsIngested: 0, alertsCreated: 0, alertsUpdated: 0, notEvaluated: [] };
  const failed = new Map<CheckId, string>();
  const evaluated: CheckId[] = [];
  const fail = (ids: CheckId[], reason: string) => {
    for (const id of ids) failed.set(id, reason);
  };
  let cfg: ActiveConfig;
  let configs: ActiveConfig[];
  let now: Date;
  let since: Date;
  let gap: { from: Date; to: Date } | null = null;
  try {
    const pre = await withViewWrite(deps.db, 'monitor', async (trx) => {
      const sys = await trx.selectFrom('system_state').select('mode').executeTakeFirst();
      if (!sys || !admission(sys.mode, 'MONITOR_SCAN').admitted) return null;
      const t = await serverNow(trx, deps.clock);
      const state = await trx.selectFrom('monitor_state').select('last_scan_at').executeTakeFirst();
      return { t, last: state ? new Date(state.last_scan_at) : null, configs: await allMonitoringConfigs(trx) };
    });
    if (!pre) return { ...out, skipped: 'MAINTENANCE' };
    now = pre.t;
    configs = pre.configs;
    cfg = configs[configs.length - 1]!;
    const floor = new Date(now.getTime() - MAX_CATCH_UP_MS);
    const from = pre.last ? new Date(Math.min(now.getTime() - SCAN_WINDOW_MS, pre.last.getTime() - SCAN_WINDOW_MS)) : new Date(now.getTime() - SCAN_WINDOW_MS);
    since = from < floor ? floor : from;
    if (pre.last && pre.last < floor) gap = { from: pre.last, to: floor }; // monitoring did not run for longer than the catch-up bound: that period is NOT evaluated
  } catch (err) {
    const f = classifyDbError(err);
    if (f.kind === 'LOCK_TIMEOUT') return { ...out, skipped: 'BUSY' };
    // Not even the configuration could be read: record every check as not evaluated, best effort, and surface the failure to the caller's logger.
    try {
      const t = deps.clock ? deps.clock() : new Date();
      await recordStatus(deps.db, { now: t, version: null }, [], new Map(CHECK_IDS.map((id) => [id, reasonOf(err)])));
    } catch {
      /* the store itself is unavailable; the Monitoring view reports a stale monitor as not evaluated */
    }
    throw err;
  }
  const ctx: Ctx = { now, since, cfg, counts: { created: 0, updated: 0 } };
  const EVENT_CHECKS: CheckId[] = ['MON-REPEATED-DENIAL', 'MON-UNAPPROVED-TOOL', 'MON-OUT-OF-SCOPE-DATA'];
  const USAGE_CHECKS: CheckId[] = ['MON-TOOL-USAGE', 'MON-COST'];
  let ingestOk = true;
  let saturated = false;
  let busy = false;
  /** Runs one phase in its own transaction. A failed phase rolls back whole (its counts too) and leaves ITS checks "not evaluated" with a stable reason. */
  const phase = async (ids: CheckId[], fn: (trx: Trx) => Promise<void>): Promise<boolean> => {
    const snapshot = { ...ctx.counts };
    try {
      await withViewWrite(deps.db, 'monitor', fn);
      evaluated.push(...ids);
      return true;
    } catch (err) {
      ctx.counts.created = snapshot.created;
      ctx.counts.updated = snapshot.updated;
      const reason = reasonOf(err);
      if (reason === 'LOCK_TIMEOUT') busy = true; // behind a governance mutation: not a finding about the inputs, the next scan tries again
      fail(ids, reason);
      out.notEvaluated.push(...ids.map((check) => ({ check, reason })));
      return false;
    }
  };
  if (!(await phase(EVENT_CHECKS, async (trx) => { out.decisionsIngested = await ingestDecisions(trx, ctx); saturated ||= out.decisionsIngested >= SCAN_BATCH; }))) ingestOk = false;
  const usageOk = await phase([], async (trx) => { out.attemptsIngested = await ingestAttempts(trx, ctx, configs); saturated ||= out.attemptsIngested >= SCAN_BATCH; });
  if (!usageOk) {
    ingestOk = false;
    fail(USAGE_CHECKS, 'USAGE_INGESTION_FAILED');
    out.notEvaluated.push(...USAGE_CHECKS.map((check) => ({ check, reason: 'USAGE_INGESTION_FAILED' })));
  }
  await phase(['MON-DATA-VOLUME'], (trx) => evalDataVolume(trx, ctx));
  if (usageOk) {
    await phase(['MON-TOOL-USAGE'], (trx) => evalToolUsage(trx, ctx));
    await phase(['MON-COST'], (trx) => evalCost(trx, ctx));
  }
  await phase(['MON-OUTPUT-CHECK', 'MON-OUTPUT-DRIFT'], (trx) => evalDrift(trx, ctx));
  if (busy) return { ...out, skipped: 'BUSY', alertsCreated: ctx.counts.created, alertsUpdated: ctx.counts.updated };
  out.alertsCreated = ctx.counts.created;
  out.alertsUpdated = ctx.counts.updated;
  try {
    await recordStatus(deps.db, { now, version: cfg.version }, evaluated, failed);
    if (ingestOk && !saturated) {
      await withViewWrite(deps.db, 'monitor', async (trx) => {
        await sql`insert into monitor_state (singleton, last_scan_at, gap_from, gap_to) values (true, ${now}, ${gap?.from ?? null}, ${gap?.to ?? null})
          on conflict (singleton) do update set last_scan_at = greatest(monitor_state.last_scan_at, excluded.last_scan_at),
            gap_from = coalesce(excluded.gap_from, monitor_state.gap_from), gap_to = coalesce(excluded.gap_to, monitor_state.gap_to)`.execute(trx);
      });
    }
  } catch {
    // The scan's alert work is committed; only the progress record failed, so the next scan covers the same window again (overlap is harmless).
  }
  return out;
}
/** The production loop (every 5 s). Several instances may run it: claims are unique, upserts are conditional, and a busy or failed scan is simply repeated. */
export function startMonitor(
  deps: MonitorDeps,
  opts: { intervalMs?: number; onError?: (err: unknown) => void; onScan?: (r: ScanResult) => void; shouldRun?: () => boolean } = {},
): SweeperHandle {
  return startPeriodic(() => scanOnce(deps), { intervalMs: opts.intervalMs ?? 5000, onError: opts.onError, onResult: opts.onScan, shouldRun: opts.shouldRun });
}
export { latestMonitoringConfig };
