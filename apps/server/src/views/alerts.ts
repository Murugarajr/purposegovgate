import { OWNER_ROLE_LABELS, SYNTHETIC_COST_LABEL, describeChecks, isClosedAlert, recommendationText, DEFAULT_MONITORING_CONFIG, type RecommendedAction } from '@pgg/core';
import { sql } from 'kysely';
import type { Trx } from '../db/tx';
import { useCaseVisible, type Visibility } from './visibility';
// Alerts as the UI and the read API show them (R18.11, R18.12, D5, D6). Alerts are distinct from recorded policy denials: they come from the Monitoring Checks only.
export interface AlertDto {
  id: string;
  checkId: string;
  checkName: string;
  severity: string;
  status: string;
  agent: { id: string; name: string };
  useCase: { id: string; name: string };
  resource: string;
  operation: string;
  /** The value that met the threshold, and the first one recorded. A cost is in simulation units (R18.19). */
  observedValue: number;
  firstObservedValue: number;
  valueUnit: string | null;
  valueLabel: string | null;
  threshold: Record<string, unknown>;
  windowSeconds: number | null;
  /** The configuration version applied when the Alert was created, and the one applied by the latest match. */
  configVersion: number;
  lastConfigVersion: number;
  /** The default owner role, resolved from the affected use case when the Alert was created. `person` is null when the use case has no such owner: shown as unassigned. */
  owner: { role: string; roleLabel: string; person: { id: string; name: string } | null; unassigned: boolean };
  recommendedAction: RecommendedAction;
  recommendation: string;
  firstSeenAt: string;
  lastSeenAt: string;
  evidenceCount: number;
  evidence: { sourceType: string; sourceId: string; requestId: string | null; configVersion: number; observedValue: number }[];
  statusChangedAt: string | null;
  statusChangedBy: string | null;
  closed: boolean;
}
export interface AlertFilter {
  agentId?: string;
  alertId?: string;
  activeOnly?: boolean;
  status?: string;
  limit?: number;
}
const NAMES: Record<string, string> = Object.fromEntries(describeChecks(DEFAULT_MONITORING_CONFIG).map((c) => [c.id, c.name]));
interface Row {
  id: string;
  check_id: string;
  agent_id: string;
  agent: string;
  use_case_id: string;
  use_case: string;
  resource_id: string;
  operation: string;
  status: string;
  severity: string;
  threshold: Record<string, unknown>;
  window_seconds: number | null;
  config_version: number;
  last_config_version: number;
  first_observed_value: string;
  observed_value: string;
  owner_role: string;
  owner_account_id: string | null;
  owner_name: string | null;
  recommended_action: RecommendedAction;
  first_seen_at: Date;
  last_seen_at: Date;
  evidence_count: number;
  status_changed_at: Date | null;
  changed_by_name: string | null;
}
/**
 * The Alerts the viewer may see: an Administrator, Reviewer or Auditor sees all, a use-case owner sees those of their assigned use cases, and anyone else sees none. The total
 * is counted under the same filter. Reviewer and Auditor visibility grants no mutation authority; that is decided separately, per action, by the route that performs it.
 */
export async function listAlerts(q: Trx, vis: Visibility, f: AlertFilter = {}): Promise<{ total: number; items: AlertDto[] }> {
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 100);
  const where = sql`${useCaseVisible(vis, sql.ref('a.use_case_id'))}
    ${f.agentId ? sql`and a.agent_id = ${f.agentId}` : sql``}
    ${f.alertId ? sql`and a.id = ${f.alertId}` : sql``}
    ${f.activeOnly ? sql`and a.status not in ('RESOLVED', 'FALSE_POSITIVE')` : sql``}
    ${f.status ? sql`and a.status = ${f.status}` : sql``}`;
  const total = (await sql<{ n: number }>`select count(*)::int as n from alerts a where ${where}`.execute(q)).rows[0]!.n;
  const rows = (
    await sql<Row>`
      select a.id, a.check_id, a.agent_id, ag.name as agent, a.use_case_id, u.name as use_case, a.resource_id, a.operation, a.status, a.severity, a.threshold, a.window_seconds,
             a.config_version, a.last_config_version, a.first_observed_value::text, a.observed_value::text, a.owner_role, a.owner_account_id, ow.display_name as owner_name,
             a.recommended_action, a.first_seen_at, a.last_seen_at, a.evidence_count, a.status_changed_at, cb.display_name as changed_by_name
      from alerts a join agents ag on ag.id = a.agent_id join use_cases u on u.id = a.use_case_id
        left join accounts ow on ow.id = a.owner_account_id left join accounts cb on cb.id = a.status_changed_by
      where ${where}
      order by a.last_seen_at desc, a.id limit ${limit}`.execute(q)
  ).rows;
  if (rows.length === 0) return { total, items: [] };
  const ev = (
    await sql<{ alert_id: string; source_type: string; source_id: string; request_id: string | null; config_version: number; observed_value: string }>`
      select alert_id, source_type, source_id, request_id, config_version, observed_value::text from alert_evidence where alert_id = any(${rows.map((r) => r.id)}::uuid[]) order by recorded_at desc, source_id limit ${rows.length * 20}`.execute(q)
  ).rows;
  const items = rows.map<AlertDto>((r) => {
    const cost = r.check_id === 'MON-COST';
    return {
      id: r.id, checkId: r.check_id, checkName: NAMES[r.check_id] ?? r.check_id, severity: r.severity, status: r.status,
      agent: { id: r.agent_id, name: r.agent }, useCase: { id: r.use_case_id, name: r.use_case }, resource: r.resource_id, operation: r.operation,
      observedValue: Number(r.observed_value), firstObservedValue: Number(r.first_observed_value), valueUnit: cost ? 'simulation units' : null, valueLabel: cost ? SYNTHETIC_COST_LABEL : null,
      threshold: r.threshold, windowSeconds: r.window_seconds, configVersion: r.config_version, lastConfigVersion: r.last_config_version,
      owner: { role: r.owner_role, roleLabel: OWNER_ROLE_LABELS[r.owner_role] ?? r.owner_role, person: r.owner_account_id ? { id: r.owner_account_id, name: r.owner_name ?? 'unknown' } : null, unassigned: !r.owner_account_id },
      recommendedAction: r.recommended_action, recommendation: recommendationText(r.recommended_action),
      firstSeenAt: new Date(r.first_seen_at).toISOString(), lastSeenAt: new Date(r.last_seen_at).toISOString(), evidenceCount: r.evidence_count,
      evidence: ev.filter((e) => e.alert_id === r.id).slice(0, 20).map((e) => ({ sourceType: e.source_type, sourceId: e.source_id, requestId: e.request_id, configVersion: e.config_version, observedValue: Number(e.observed_value) })),
      statusChangedAt: r.status_changed_at ? new Date(r.status_changed_at).toISOString() : null, statusChangedBy: r.changed_by_name, closed: isClosedAlert(r.status),
    };
  });
  return { total, items };
}
