import { RECORDED_DENIALS_NOTE, RECORDED_DENIALS_TITLE, explain, redactSecrets, type Audience, type AuditQuery, type ReasonCode } from '@pgg/core';
import { sql } from 'kysely';
import type { Trx } from '../db/tx';
import { canSeeLifecycle, requestVisible, type Visibility } from './visibility';
// Audit timeline, audit search, recorded policy denials and the decision explanation (R15.9, R20.1, R20.2, R20.4, R22.1, D2, D6). Every query takes its filter from
// `requestVisible`, so a list, its total and a single read always agree. Payload summaries pass through the redaction module; Findings only reach roles allowed to see them.
export const AUDIT_PAGE_MAX = 100;
export const ORDERING_NOTE = 'Events are listed in sequence-number (allocation) order, not commit order. Gaps are normal.';
export interface AuditEventDto {
  seq: string;
  eventId: string;
  ts: string;
  actorId: string;
  actorType: string;
  action: string;
  resourceType: string;
  resourceId: string;
  requestId: string | null;
  decision: string | null;
  reasonCode: string | null;
  policyVersion: string | null;
  findings?: unknown;
  summary: unknown;
}
interface EventRow {
  seq: string;
  event_id: string;
  ts: Date;
  actor_id: string;
  actor_type: string;
  action: string;
  resource_type: string;
  resource_id: string;
  request_id: string | null;
  decision: string | null;
  reason_code: string | null;
  policy_version: string | null;
  findings: unknown;
  payload_summary: unknown;
}
const eventDto = (e: EventRow, vis: Visibility): AuditEventDto => ({
  seq: e.seq, eventId: e.event_id, ts: new Date(e.ts).toISOString(), actorId: e.actor_id, actorType: e.actor_type, action: e.action, resourceType: e.resource_type, resourceId: e.resource_id,
  requestId: e.request_id, decision: e.decision, reasonCode: e.reason_code, policyVersion: e.policy_version,
  ...(vis.findings ? { findings: e.findings } : {}), summary: redactSecrets(e.payload_summary),
});
const EVENT_COLUMNS = sql`e.seq::text as seq, e.event_id, e.ts, e.actor_id, e.actor_type, e.action, e.resource_type, e.resource_id, e.request_id, e.decision, e.reason_code, e.policy_version, e.findings, e.payload_summary`;
export interface AuditFilter {
  requestId?: string;
  agentId?: string;
  action?: string;
  resourceType?: string;
  decision?: string;
  reasonCode?: string;
  from?: Date;
  to?: Date;
  /** Keyset page: events with a smaller `seq` than this (allocation order). */
  beforeSeq?: string;
  limit?: number;
}
export interface AuditSearchResult {
  /** Events the viewer may see that match the filters. Counted under the same visibility filter as the page. */
  total: number;
  events: AuditEventDto[];
  nextBeforeSeq: string | null;
  orderingNote: string;
}
/**
 * Audit search. Administrator, Reviewer and Auditor see every event, including those not tied to a request. A use-case owner sees only events of requests of their assigned use
 * cases; a plain Requester only events of their own requests. No filter can reach an event the viewer may not read: the visibility predicate is part of the same WHERE clause.
 */
export async function searchAudit(q: Trx, vis: Visibility, f: AuditFilter): Promise<AuditSearchResult> {
  const limit = Math.min(Math.max(f.limit ?? 50, 1), AUDIT_PAGE_MAX);
  const scope = vis.all ? sql`true` : sql`(e.request_id is not null and ${requestVisible(vis)})`;
  const where = sql`${scope}
    ${f.requestId ? sql`and e.request_id = ${f.requestId}` : sql``}
    ${f.agentId ? sql`and r.agent_id = ${f.agentId}` : sql``}
    ${f.action ? sql`and e.action = ${f.action}` : sql``}
    ${f.resourceType ? sql`and e.resource_type = ${f.resourceType}` : sql``}
    ${f.decision ? sql`and e.decision = ${f.decision}` : sql``}
    ${f.reasonCode ? sql`and e.reason_code = ${f.reasonCode}` : sql``}
    ${f.from ? sql`and e.ts >= ${f.from}` : sql``}
    ${f.to ? sql`and e.ts <= ${f.to}` : sql``}`;
  const from = sql`audit_events e left join action_requests r on r.id = e.request_id left join agents ag on ag.id = r.agent_id`;
  const total = (await sql<{ n: number }>`select count(*)::int as n from ${from} where ${where}`.execute(q)).rows[0]!.n;
  const rows = (
    await sql<EventRow>`select ${EVENT_COLUMNS} from ${from} where ${where} ${f.beforeSeq ? sql`and e.seq < ${f.beforeSeq}::bigint` : sql``} order by e.seq desc limit ${limit + 1}`.execute(q)
  ).rows;
  const page = rows.slice(0, limit);
  return { total, events: page.map((e) => eventDto(e, vis)), nextBeforeSeq: rows.length > limit ? page[page.length - 1]!.seq : null, orderingNote: ORDERING_NOTE };
}
export interface TimelineResult {
  request: { id: string; status: string; decision: string | null; primaryReasonCode: string | null; actionType: string; resourceName: string | null; policyVersion: string | null; createdAt: string };
  orderingNote: string;
  events: AuditEventDto[];
  truncated: boolean;
}
/** The audit timeline of one request (R15.9, R22.1), in `seq` order, or null when the request is missing or not visible (the caller answers identically for both). */
export async function readTimeline(q: Trx, vis: Visibility, requestId: string, limit = 200): Promise<TimelineResult | null> {
  const r = (
    await sql<{ id: string; status: string; primary_reason_code: string | null; action_type: string; created_at: Date; decision: string | null; policy_version: string | null; resource_name: string | null }>`
      select r.id, r.status, r.primary_reason_code, r.action_type, r.created_at, d.decision, d.policy_version, coalesce(ds.name, t.name) as resource_name
      from action_requests r join agents ag on ag.id = r.agent_id left join decisions d on d.request_id = r.id and d.kind = 'INITIAL'
        left join datasets ds on ds.id = r.resource_id left join tools t on t.id = r.resource_id
      where r.id = ${requestId} and ${requestVisible(vis)}`.execute(q)
  ).rows[0];
  if (!r) return null;
  const cap = Math.min(Math.max(limit, 1), 500);
  const rows = (await sql<EventRow>`select ${EVENT_COLUMNS} from audit_events e where e.request_id = ${requestId} order by e.seq limit ${cap + 1}`.execute(q)).rows;
  return {
    request: { id: r.id, status: r.status, decision: r.decision, primaryReasonCode: r.primary_reason_code, actionType: r.action_type, resourceName: r.resource_name, policyVersion: r.policy_version, createdAt: new Date(r.created_at).toISOString() },
    orderingNote: 'Events are listed in sequence-number (allocation) order. Within one request this equals commit order.',
    events: rows.slice(0, cap).map((e) => eventDto(e, vis)), truncated: rows.length > cap,
  };
}
export interface DenialDto {
  decisionId: string;
  requestId: string;
  kind: string;
  reasonCode: string | null;
  explanation: string;
  agent: { id: string; name: string };
  resource: string | null;
  operation: string;
  policyVersion: string;
  createdAt: string;
  /** Finding codes, only for the roles that may see Findings (R11.13). */
  findingCodes?: string[];
}
export interface DenialList {
  title: string;
  note: string;
  total: number;
  items: DenialDto[];
}
const audienceFor = (vis: Visibility, useCaseId: string): Audience => (canSeeLifecycle(vis, useCaseId) ? 'authorized' : 'agent');
interface DenialRow {
  id: string;
  request_id: string;
  kind: string;
  primary_code: string | null;
  findings: { code?: string }[] | null;
  policy_version: string;
  created_at: Date;
  agent_id: string;
  agent: string;
  use_case_id: string;
  resource: string | null;
  operation: string;
  resource_name_for_explain: string | null;
}
/**
 * "Recorded policy denials" (D2): DENY Decisions and denied Re-evaluation Records with their Reason Code and the deterministic plain-language explanation, source IDs and
 * timestamps. Raw parameters, model output and findings the viewer may not see are never included. These are decisions of the gate, not legal or regulatory findings.
 */
export async function listDenials(q: Trx, vis: Visibility, opts: { limit?: number; agentId?: string } = {}): Promise<DenialList> {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const where = sql`d.decision = 'DENY' and ${requestVisible(vis)} ${opts.agentId ? sql`and r.agent_id = ${opts.agentId}` : sql``}`;
  const base = sql`decisions d join action_requests r on r.id = d.request_id join agents ag on ag.id = r.agent_id left join datasets ds on ds.id = r.resource_id left join tools t on t.id = r.resource_id`;
  const total = (await sql<{ n: number }>`select count(*)::int as n from ${base} where ${where}`.execute(q)).rows[0]!.n;
  const rows = (
    await sql<DenialRow>`
      select d.id, d.request_id, d.kind, d.primary_code, d.findings, d.policy_version, d.created_at, r.agent_id, ag.name as agent, ag.use_case_id, coalesce(ds.name, t.name) as resource, r.operation,
             coalesce(ds.name, t.name) as resource_name_for_explain
      from ${base} where ${where} order by d.created_at desc, d.id desc limit ${limit}`.execute(q)
  ).rows;
  return {
    title: RECORDED_DENIALS_TITLE, note: RECORDED_DENIALS_NOTE, total,
    items: rows.map((d) => ({
      decisionId: d.id, requestId: d.request_id, kind: d.kind, reasonCode: d.primary_code,
      explanation: explain(d.primary_code as ReasonCode | null, { resourceName: d.resource_name_for_explain ?? undefined, agentName: d.agent }, audienceFor(vis, d.use_case_id)),
      agent: { id: d.agent_id, name: d.agent }, resource: d.resource, operation: d.operation, policyVersion: d.policy_version, createdAt: new Date(d.created_at).toISOString(),
      ...(vis.findings ? { findingCodes: (d.findings ?? []).map((f) => f.code ?? '').filter(Boolean) } : {}),
    })),
  };
}
export interface RecentDecision {
  decisionId: string;
  requestId: string;
  kind: string;
  decision: string;
  reasonCode: string | null;
  explanation: string;
  agent: string;
  resource: string | null;
  createdAt: string;
  /** R20.3: for a REQUIRE_APPROVAL Decision, the next required action. */
  next: { requiredRole: string; approverStatus: string; expiresAt: string } | null;
}
/** Recent Decisions in plain language beside their Reason Code (R20.2, R20.3). */
export async function listRecentDecisions(q: Trx, vis: Visibility, limit = 10): Promise<{ total: number; items: RecentDecision[] }> {
  const base = sql`decisions d join action_requests r on r.id = d.request_id join agents ag on ag.id = r.agent_id left join datasets ds on ds.id = r.resource_id left join tools t on t.id = r.resource_id left join approval_tasks tk on tk.request_id = r.id`;
  const where = sql`${requestVisible(vis)}`;
  const total = (await sql<{ n: number }>`select count(*)::int as n from decisions d join action_requests r on r.id = d.request_id join agents ag on ag.id = r.agent_id where ${where}`.execute(q)).rows[0]!.n;
  const rows = (
    await sql<{ id: string; request_id: string; kind: string; decision: string; primary_code: string | null; created_at: Date; agent: string; use_case_id: string; resource: string | null; required_role: string | null; task_status: string | null; task_expires: Date | null }>`
      select d.id, d.request_id, d.kind, d.decision, d.primary_code, d.created_at, ag.name as agent, ag.use_case_id, coalesce(ds.name, t.name) as resource,
             tk.required_role, tk.status as task_status, tk.expires_at as task_expires
      from ${base} where ${where} order by d.created_at desc, d.id desc limit ${Math.min(Math.max(limit, 1), 50)}`.execute(q)
  ).rows;
  return {
    total,
    items: rows.map((d) => ({
      decisionId: d.id, requestId: d.request_id, kind: d.kind, decision: d.decision, reasonCode: d.primary_code,
      explanation: explain(d.primary_code as ReasonCode | null, { resourceName: d.resource ?? undefined, agentName: d.agent }, audienceFor(vis, d.use_case_id)),
      agent: d.agent, resource: d.resource, createdAt: new Date(d.created_at).toISOString(),
      next: d.decision === 'REQUIRE_APPROVAL' && d.required_role && d.task_expires ? { requiredRole: d.required_role, approverStatus: d.task_status ?? 'UNKNOWN', expiresAt: new Date(d.task_expires).toISOString() } : null,
    })),
  };
}
export interface ExplanationDto {
  decisionId: string;
  requestId: string;
  kind: string;
  decision: string;
  reasonCode: string | null;
  explanation: string;
  policyVersion: string;
  createdAt: string;
  findingCodes?: string[];
  /** R22.4 and R11.11: the explanation is a deterministic template. It contains no AI-generated text, and reading it changes no recorded Decision. */
  aiGenerated: false;
  basis: string;
}
/** `explain_decision`: the plain-language explanation of a recorded Decision, from the deterministic template (R11.14). */
export async function explainDecision(q: Trx, vis: Visibility, decisionId: string): Promise<ExplanationDto | null> {
  const d = (
    await sql<{ id: string; request_id: string; kind: string; decision: string; primary_code: string | null; findings: { code?: string }[] | null; policy_version: string; created_at: Date; use_case_id: string; resource: string | null; agent: string }>`
      select d.id, d.request_id, d.kind, d.decision, d.primary_code, d.findings, d.policy_version, d.created_at, ag.use_case_id, coalesce(ds.name, t.name) as resource, ag.name as agent
      from decisions d join action_requests r on r.id = d.request_id join agents ag on ag.id = r.agent_id left join datasets ds on ds.id = r.resource_id left join tools t on t.id = r.resource_id
      where d.id = ${decisionId} and ${requestVisible(vis)}`.execute(q)
  ).rows[0];
  if (!d) return null;
  return {
    decisionId: d.id, requestId: d.request_id, kind: d.kind, decision: d.decision, reasonCode: d.primary_code,
    explanation: explain(d.primary_code as ReasonCode | null, { resourceName: d.resource ?? undefined, agentName: d.agent }, audienceFor(vis, d.use_case_id)),
    policyVersion: d.policy_version, createdAt: new Date(d.created_at).toISOString(), aiGenerated: false,
    basis: 'A deterministic template keyed by the recorded reason code. It is not AI-generated and it does not change the recorded Decision.',
    ...(vis.findings ? { findingCodes: (d.findings ?? []).map((f) => f.code ?? '').filter(Boolean) } : {}),
  };
}
export const auditFilterOf = (q: AuditQuery): AuditFilter => ({
  requestId: q.request_id, agentId: q.agent_id, action: q.action, resourceType: q.resource_type, decision: q.decision, reasonCode: q.reason_code,
  from: q.from ? new Date(q.from) : undefined, to: q.to ? new Date(q.to) : undefined, beforeSeq: q.before_seq, limit: q.limit,
});
