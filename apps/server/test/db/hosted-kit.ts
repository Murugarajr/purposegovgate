import { uuidv7 } from '@pgg/core';
import { IDS, type Harness } from './harness';
import type { refundKit } from './refund-kit';
/** The synthetic ticket fields the agent obtains through the governed read and submits as the drafting payload (S4 amendment D2). */
export const TICKET = { ticket_id: 'TCK-1042', ticket_subject: 'Damaged item received (synthetic)', ticket_summary: 'Synthetic customer reports a damaged item and asks for a refund of 12.50 GBP.' } as const;
export const OUTBOX_DESTINATION = 'DEMO_OUTBOX';
/** Helpers for the S4 hosted tests. Everything goes through the real gateway and human routes. */
export function hostedKit(h: Harness, k: ReturnType<typeof refundKit>) {
  const draftBody = (over: Record<string, unknown> = {}, params: Record<string, string> = {}) =>
    h.body({ action_type: 'TOOL_INVOCATION', resource_type: 'TOOL', resource_id: IDS.draftTool, operation: 'WRITE', requested_fields: [], params: { ...TICKET, ...params }, ...over });
  /** A drafting request through the gateway, like the agent. */
  async function draft(opts: { key?: string; ref?: string; params?: Record<string, string>; over?: Record<string, unknown>; username?: string; apiKey?: string | null; integrationId?: string } = {}) {
    const ref = opts.ref ?? (await h.ref(opts.username ?? 'demo-requester', opts.integrationId ? { integrationId: opts.integrationId } : {}));
    const body = draftBody({ idempotency_key: opts.key ?? uuidv7().replaceAll('-', ''), ...(opts.over ?? {}) }, opts.params);
    const res = await h.post(body, { ref, ...(opts.apiKey !== undefined ? { key: opts.apiKey } : {}) });
    return { requestId: res.json?.request_id as string, key: body.idempotency_key as string, body, ref, res };
  }
  const gwRelease = async (requestId: string, ref: string, key: string | null = h.secrets.integrationKey) => {
    const res = await h.app.inject({ method: 'POST', url: `/gw/v1/actions/${requestId}/release`, headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}), 'x-pgg-requester-session': ref }, payload: '{}' });
    let json: any = null;
    try { json = JSON.parse(res.body); } catch { /* not JSON */ }
    return { status: res.statusCode, json, text: res.body, headers: res.headers };
  };
  const uiRelease = (who: string, requestId: string) => k.api(who, 'POST', `/api/v1/requests/${requestId}/release`, {});
  const request = (id: string) => h.owner<{ status: string; primary_reason_code: string | null; action_class: string; dispatched_at: Date | null }>('select status, primary_reason_code, action_class, dispatched_at from action_requests where id = $1', [id]).then((r) => r[0]!);
  const attempts = (id: string) => h.owner<{ outcome: string; kind: string; attempt_id: string; dispatch_attempt_id: string | null }>('select outcome, kind, attempt_id, dispatch_attempt_id from execution_attempts where request_id = $1 and kind = $2 order by created_at, outcome', [id, 'HOSTED']);
  const output = (id: string) => h.owner<{ output: string; output_sha256: string }>('select output, output_sha256 from model_outputs where request_id = $1', [id]).then((r) => r[0]);
  const releases = (id: string) => h.owner<{ decision: string; reason_code: string | null; payload_summary: any }>(`select payload_summary->>'decision' as decision, reason_code, payload_summary from audit_events where request_id = $1 and action = 'OUTPUT_RELEASE_ATTEMPT' order by seq`, [id]);
  const reevals = (id: string) => h.owner<{ decision: string; primary_code: string | null }>(`select decision, primary_code from decisions where request_id = $1 and kind = 'REEVAL_RELEASE' order by created_at, id`, [id]);
  const actions = (id: string) => h.owner<{ action: string }>('select action from audit_events where request_id = $1 order by seq', [id]).then((r) => r.map((x) => x.action));
  const unresolvedTxns = () => h.owner<{ pid: number }>(`select pid from pg_stat_activity where datname = current_database() and state = 'idle in transaction' and backend_xid is not null`);
  /** A draft that needs approval (an explicit REQUIRE_APPROVAL rule on the draft Tool, added by the caller), approved by the Business Owner: AUTHORIZED, not yet reserved. */
  async function approvedDraft(opts: { ref?: string; params?: Record<string, string> } = {}) {
    const d = await draft(opts);
    if (d.res.json?.status !== 'AWAITING_APPROVAL') throw new Error(`expected AWAITING_APPROVAL, got ${JSON.stringify(d.res.json)}`);
    const task = (await k.taskOf(d.requestId))!;
    const approved = await k.decide(task.id, 'demo-business-owner', { decision: 'APPROVE', request_digest: Buffer.from(task.request_digest).toString('hex') });
    if (approved.status !== 200) throw new Error(`approval failed: ${approved.status} ${approved.text}`);
    return d;
  }
  /** Server backends (the application role) that hold any lock or an open transaction right now. */
  const serverLocks = () => h.owner<{ locktype: string; mode: string }>(
    `select l.locktype, l.mode from pg_locks l join pg_stat_activity a on a.pid = l.pid
     where a.datname = current_database() and a.usename = 'pgg_app' and l.locktype in ('advisory', 'transactionid', 'tuple')`);
  const serverIdleInTx = () => h.owner<{ pid: number }>(`select pid from pg_stat_activity where datname = current_database() and usename = 'pgg_app' and state like 'idle in transaction%'`);
  return { draftBody, draft, approvedDraft, serverLocks, serverIdleInTx, gwRelease, uiRelease, request, attempts, output, releases, reevals, actions, unresolvedTxns };
}
