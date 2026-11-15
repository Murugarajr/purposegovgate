import { randomUUID } from 'node:crypto';
import { uuidv7 } from '@pgg/core';
import { scanOnce, type ScanResult } from '../../src/monitor/worker';
import { IDS, type Harness } from './harness';
import type { refundKit } from './refund-kit';
// Helpers for the S5 monitoring tests. Every fact is created through the REAL gateway and routes; only its TIMESTAMP is moved (as the database owner, with triggers off, which is the
// only way anything can move an append-only row) so a test can place facts exactly at a window boundary without waiting. The scan then runs with an injected server clock.
// Test times are in a virtual year far from every real timestamp (and from each other file's year) in the shared database, so a scan never ingests another file's facts.
/** Each test FILE picks its own virtual year (`setVirtualYear`), because append-only facts from one file stay in the shared database for the rest of the run. */
let virtualYear = 2031;
export const setVirtualYear = (y: number) => { virtualYear = y; };
export const at = (hours: number, minutes = 0, seconds = 0): Date => new Date(Date.UTC(virtualYear, 0, 1, hours, minutes, seconds));
const iso = (d: Date) => d.toISOString();
const uuids = (ids: string[]) => `'{${ids.join(',')}}'::uuid[]`;
export function monitorKit(h: Harness, _k?: ReturnType<typeof refundKit>) {
  const ownerTx = (statements: string) => h.owner(`begin; set local session_replication_role = replica; ${statements}; commit`);
  /** Removes every monitoring row (owner, triggers off). Test cleanup only: the behavior under test never deletes anything. */
  const resetMonitor = () =>
    ownerTx(`delete from alert_evidence; delete from alerts; delete from monitor_processed; delete from usage_facts; delete from usage_starts; delete from monitor_check_status; delete from monitor_state;
      delete from monitoring_config_versions where version > 1; delete from phrase_lists where version > 1`);
  /** Moves existing facts to a chosen time. */
  const shift = (table: 'decisions' | 'execution_attempts' | 'draft_checks', key: string, ids: string[], when: Date) =>
    ownerTx(`update ${table} set created_at = '${iso(when)}' where ${key} = any(${uuids(ids)})`);
  const shiftAudit = (ids: string[], when: Date) => ownerTx(`update audit_events set ts = '${iso(when)}' where event_id = any(${uuids(ids)})`);
  const scan = (when: Date): Promise<ScanResult> => scanOnce({ db: h.db, clock: () => when });
  const decisionIds = async (requestId: string) => (await h.owner<{ id: string }>(`select id from decisions where request_id = $1 order by created_at, id`, [requestId])).map((r) => r.id);
  type Denial = 'HR' | 'HR_PROHIBITED' | 'TOOL' | 'TOOL_OTHER';
  /** A real denied request. `HR`: DATASET_ACCESS_NOT_APPROVED; `HR_PROHIBITED`: a PROHIBITED field too; `TOOL`: the publish tool asked for an operation it holds no Permission for. */
  async function denied(kind: Denial, when?: Date): Promise<{ requestId: string; decisionId: string }> {
    const ref = await h.ref();
    const body =
      kind === 'HR' ? h.body({ resource_id: IDS.hrDataset, requested_fields: ['department'] })
        : kind === 'HR_PROHIBITED' ? h.body({ resource_id: IDS.hrDataset, requested_fields: ['salary_band'] })
          : kind === 'TOOL' ? h.body({ action_type: 'TOOL_INVOCATION', resource_type: 'TOOL', resource_id: IDS.publishTool, operation: 'WRITE', requested_fields: [], params: { note: 'x' } })
            : h.body({ action_type: 'TOOL_INVOCATION', resource_type: 'TOOL', resource_id: IDS.refundTool, operation: 'READ', requested_fields: [], params: { note: 'x' } });
    const r = await h.post(body, { ref });
    if (r.json?.decision !== 'DENY') throw new Error(`expected a denial, got ${r.text}`);
    const requestId = r.json.request_id as string;
    const [decisionId] = await decisionIds(requestId);
    if (when) await shift('decisions', 'id', [decisionId!], when);
    return { requestId, decisionId: decisionId! };
  }
  const alerts = (where = 'true') =>
    h.owner<any>(`select id, check_id, status, severity, observed_value::float as observed_value, first_observed_value::float as first_observed_value, config_version, last_config_version, window_seconds, threshold, owner_role, owner_account_id,
      recommended_action, evidence_count, resource_id, operation, first_seen_at, last_seen_at, use_case_id, agent_id from alerts where ${where} order by first_seen_at, id`);
  const evidence = (alertId: string) => h.owner<any>(`select source_type, source_id, request_id, config_version, observed_value::float as observed_value from alert_evidence where alert_id = $1 order by recorded_at, source_id`, [alertId]);
  const alertsOf = (checkId: string) => alerts(`check_id = '${checkId}'`);
  /** A LOCAL attempt row on an existing request (the shape the schema allows), at a chosen time, for window and price tests. A request can have only one COMMITTED attempt, so the default is a ROLLED_BACK one, which counts the same. */
  async function localAttempt(requestId: string, when: Date, outcome: 'COMMITTED' | 'ROLLED_BACK' = 'ROLLED_BACK'): Promise<string> {
    const id = uuidv7();
    await h.owner(`insert into execution_attempts (attempt_id, request_id, kind, outcome, created_at) values ($1, $2, 'LOCAL', $3, $4)`, [id, requestId, outcome, iso(when)]);
    return id;
  }
  /** `n` LOCAL attempts on a request, one second apart from `when`, in one statement. */
  const localAttempts = (requestId: string, when: Date, n: number, outcome: 'COMMITTED' | 'ROLLED_BACK' = 'ROLLED_BACK') =>
    h.owner(`insert into execution_attempts (attempt_id, request_id, kind, outcome, created_at)
      select gen_random_uuid(), '${requestId}', 'LOCAL', '${outcome}', '${iso(when)}'::timestamptz + (g || ' seconds')::interval from generate_series(0, ${n - 1}) g`);
  /** An executed local read whose audit event carries a chosen record count and time. */
  async function readAt(when: Date, recordCount?: number): Promise<{ requestId: string; eventId: string }> {
    const ref = await h.ref();
    const r = await h.post(h.body({ idempotency_key: randomUUID().replaceAll('-', '') }), { ref });
    if (r.json?.status !== 'EXECUTED') throw new Error(`expected an executed read, got ${r.text}`);
    const requestId = r.json.request_id as string;
    const ev = (await h.owner<{ event_id: string }>(`select event_id from audit_events where request_id = $1 and action = 'EXECUTION_COMMITTED' and payload_summary->>'operation' = 'LOCAL_READ'`, [requestId]))[0]!;
    await shiftAudit([ev.event_id], when);
    if (recordCount !== undefined) await ownerTx(`update audit_events set payload_summary = jsonb_set(payload_summary, '{record_count}', '${recordCount}') where event_id = '${ev.event_id}'`);
    return { requestId, eventId: ev.event_id };
  }
  const usageFacts = () => h.owner<{ fact_id: string; kind: string; units: string; config_version: number; request_id: string; occurred_at: Date }>(`select fact_id, kind, units::text, config_version, request_id, occurred_at from usage_facts order by occurred_at, fact_id`);
  const status = () => h.owner<{ check_id: string; status: string; reason: string | null }>(`select check_id, status, reason from monitor_check_status order by check_id`);
  return { ownerTx, resetMonitor, shift, shiftAudit, scan, denied, alerts, alertsOf, evidence, localAttempt, localAttempts, readAt, usageFacts, status, decisionIds, at };
}
