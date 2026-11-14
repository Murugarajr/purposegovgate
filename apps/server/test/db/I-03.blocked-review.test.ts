import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { govKit } from './gov-kit';

// I-03 (task 14.4, D4): blocked-request review. A request becomes BLOCKED_PENDING_REVIEW when applicability cannot be determined. The
// "forced failure" is real: the request's stored scope values are made unreadable in the database (test setup), and then a REAL
// config/apply is made. Review goes through the real endpoints. There is no release control, and every outstanding cause is tracked.
const T0 = new Date('2026-11-14T10:00:00.000Z');
let current = new Date(T0);
const at = (ms: number) => (current = new Date(T0.getTime() + ms));
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
beforeAll(async () => {
  h = await startHarness({ clock: () => current });
  k = refundKit(h);
  g = govKit(h, k);
});
afterAll(async () => {
  await g.resetBaseline();
  await h.close();
});
afterEach(async () => {
  at(0);
  await h.owner('GRANT INSERT ON decisions TO pgg_app').catch(() => {});
  await g.resetBaseline();
});

const scopeOf = async (id: string) => (await h.owner<{ scope_values: any }>('select scope_values from action_requests where id = $1', [id]))[0]!.scope_values;
const setScope = (id: string, v: unknown) => h.owner('update action_requests set scope_values = $2 where id = $1', [id, JSON.stringify(v)]);
/** A request whose stored scope values are unreadable. Returns a way to make them readable again. */
async function unreadable(r: { requestId: string }) {
  const original = await scopeOf(r.requestId);
  await setScope(r.requestId, {});
  return { fix: () => setScope(r.requestId, original) };
}
const matching = (id: string) => g.apply((d) => d.policy_rules.push(g.newRule(id, { resource: IDS.refundTool, operation: 'FINANCIAL' })), { bumpPolicy: true, reason: `change ${id}` });
const nonMatching = (id: string) => g.apply((d) => d.policy_rules.push(g.newRule(id, { resource: IDS.draftTool, agent: IDS.agent })), { bumpPolicy: true, reason: `change ${id}` });
const reeval = (id: string, who = 'demo-reviewer') => k.gov(who, `blocked/${id}/reevaluate`, {});
const causesOf = async (id: string) => (await h.owner<{ findings: any[] }>(`select findings from decisions where request_id = $1 and kind = 'REEVAL_APPLICABILITY' order by created_at, id`, [id])).flatMap((d) => d.findings).filter((f) => f.code === 'APPLICABILITY_BLOCK');

describe('blocking: undetermined applicability never executes, never silently denies, and records a durable cause (R30.8)', () => {
  it('a change whose applicability cannot be determined sets the request BLOCKED_PENDING_REVIEW with its previous status kept, and the cause is structured and immutable', async () => {
    const s = await k.submit();
    await unreadable(s);
    const r = await matching('RULE-BLOCK-1');
    expect(r.status).toBe(200);
    expect(r.json.blocked_requests).toBeGreaterThanOrEqual(1);
    expect(await k.requestOf(s.requestId)).toMatchObject({ status: 'BLOCKED_PENDING_REVIEW', previous_status: 'AWAITING_APPROVAL', primary_reason_code: 'POLICY_APPLICABILITY_UNKNOWN' });
    expect((await k.taskOf(s.requestId))!.status).toBe('PENDING'); // not invalidated: the question is open, not answered
    const [cause] = await causesOf(s.requestId);
    expect(cause).toMatchObject({ code: 'APPLICABILITY_BLOCK', kind: 'RULE', entity_id: 'RULE-BLOCK-1', config_version: r.json.config_version });
    expect(cause.cause_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(cause.reasons).toContain('REQUEST_SCOPE_UNREADABLE');
    expect(cause.new).toMatchObject({ ruleId: 'RULE-BLOCK-1', revision: 1 }); // an immutable snapshot, enough to re-evaluate on its own
    expect(await g.auditCount(`action = 'REQUEST_BLOCKED_PENDING_REVIEW' and request_id = '${s.requestId}'`)).toBe(1);
    // It cannot be decided or executed, and there is no release.
    expect((await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).json.error).toBe('POLICY_APPLICABILITY_UNKNOWN');
    const rel = await k.api('demo-admin', 'POST', `/api/v1/governance/blocked/${s.requestId}/release`, {});
    expect(rel.status).toBe(404);
    expect((await k.requestOf(s.requestId))!.status).toBe('BLOCKED_PENDING_REVIEW');
  });

  it('an approved request that becomes blocked cannot be executed either (POLICY_APPLICABILITY_UNKNOWN), and no fixture row is written', async () => {
    const a = await k.authorized();
    await unreadable(a);
    await matching('RULE-BLOCK-2');
    expect(await k.requestOf(a.requestId)).toMatchObject({ status: 'BLOCKED_PENDING_REVIEW', previous_status: 'AUTHORIZED' });
    const e = await k.execute(a.requestId, a.ref);
    expect(e.json).toMatchObject({ primary_reason_code: 'POLICY_APPLICABILITY_UNKNOWN' });
    expect(e.json.status).not.toBe('EXECUTED');
    expect(await k.refundRows(a.requestId)).toBe(0);
  });

  it('an infrastructure failure while evaluating is NOT an applicability result: the whole apply fails, and nothing is blocked, denied or changed', async () => {
    const s = await k.submit();
    const v0 = (await g.config()).config_version;
    await h.owner('REVOKE INSERT ON decisions FROM pgg_app'); // the database refuses the Decision write
    const r = await matching('RULE-INFRA');
    await h.owner('GRANT INSERT ON decisions TO pgg_app');
    expect(r.status).toBeGreaterThanOrEqual(500);
    expect(await k.requestOf(s.requestId)).toMatchObject({ status: 'AWAITING_APPROVAL' });
    expect((await k.taskOf(s.requestId))!.status).toBe('PENDING');
    expect((await g.config()).config_version).toBe(v0);
    expect(await g.count(`select count(*) n from policy_rules where rule_id = 'RULE-INFRA'`)).toBe(0);
  });
});

describe('re-evaluation accounts for every outstanding cause (R30.9 to R30.15)', () => {
  it('stays blocked while applicability is still undeterminable, and records each re-evaluation', async () => {
    const s = await k.submit();
    await unreadable(s);
    await matching('RULE-STILL');
    const r = await reeval(s.requestId);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ result: 'STILL_BLOCKED', request_status: 'BLOCKED_PENDING_REVIEW' });
    expect((await k.requestOf(s.requestId))!.status).toBe('BLOCKED_PENDING_REVIEW');
    expect(await g.auditCount(`action = 'BLOCKED_REQUEST_REEVALUATED' and request_id = '${s.requestId}'`)).toBe(1);
  });

  it('a clean re-evaluation returns the request to its previous status, recording which causes were cleared; it is still subject to full revalidation', async () => {
    const a = await k.authorized();
    const u = await unreadable(a);
    await nonMatching('RULE-CLEAN');
    expect((await k.requestOf(a.requestId))!.status).toBe('BLOCKED_PENDING_REVIEW');
    await u.fix();
    const r = await reeval(a.requestId);
    expect(r.json).toMatchObject({ result: 'CLEARED', request_status: 'AUTHORIZED' });
    expect((await k.approvalOf(a.requestId))!.status).toBe('APPROVED');
    const cleared = (await h.owner<{ findings: any[] }>(`select findings from decisions where request_id = $1 and kind = 'REEVAL_APPLICABILITY' order by created_at desc, id desc limit 1`, [a.requestId]))[0]!.findings;
    const causeIds = (await causesOf(a.requestId)).map((c) => c.cause_id);
    expect(cleared.find((f: any) => f.code === 'APPLICABILITY_CLEARED').cleared_cause_ids).toEqual(causeIds);
    expect((await k.execute(a.requestId, a.ref)).json.status).toBe('EXECUTED');
  });

  it('a pending task returns to AWAITING_APPROVAL when clean, and can then be decided', async () => {
    const s = await k.submit();
    const u = await unreadable(s);
    await nonMatching('RULE-CLEAN-2');
    await u.fix();
    expect((await reeval(s.requestId)).json).toMatchObject({ result: 'CLEARED', request_status: 'AWAITING_APPROVAL' });
    expect((await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).status).toBe(200);
  });

  it('an Applicable Policy Change found on re-evaluation denies the request APPROVAL_POLICY_CHANGED and invalidates its approval (R30.13)', async () => {
    const a = await k.authorized();
    const u = await unreadable(a);
    await matching('RULE-NOW-APPLICABLE');
    await u.fix();
    expect((await reeval(a.requestId)).json).toMatchObject({ result: 'DENIED', reason: 'APPROVAL_POLICY_CHANGED' });
    expect(await k.requestOf(a.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_POLICY_CHANGED' });
    expect((await k.approvalOf(a.requestId))).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'APPLICABLE_POLICY_CHANGE' });
  });

  it('DO NOT clear a block merely because the latest change is clean: every earlier unresolved cause is still evaluated', async () => {
    const s = await k.submit();
    const u = await unreadable(s);
    await matching('RULE-OLD-CAUSE'); // would be APPLICABLE once the context is readable
    await nonMatching('RULE-LATEST-CLEAN'); // clean
    expect((await causesOf(s.requestId)).map((c) => c.entity_id)).toEqual(['RULE-OLD-CAUSE', 'RULE-LATEST-CLEAN']); // causes accumulate across repeated blocking
    await u.fix();
    const r = await reeval(s.requestId);
    expect(r.json).toMatchObject({ result: 'DENIED', reason: 'APPROVAL_POLICY_CHANGED' });
    expect((await k.requestOf(s.requestId))!.status).toBe('DENIED');
  });

  it('still blocked if ANY cause is undeterminable, even when the others are clean', async () => {
    const s = await k.submit();
    await unreadable(s);
    await nonMatching('RULE-A');
    await nonMatching('RULE-B');
    expect((await reeval(s.requestId)).json.result).toBe('STILL_BLOCKED');
  });

  it('a block with no recorded cause cannot be cleared (safe default), only invalidated', async () => {
    const s = await k.submit();
    await k.govern(`update action_requests set status = 'BLOCKED_PENDING_REVIEW', previous_status = 'AWAITING_APPROVAL' where id = '${s.requestId}'`);
    const r = await reeval(s.requestId);
    expect(r.json.result).toBe('STILL_BLOCKED');
    expect(r.json.explanation).toMatch(/No cause is recorded/);
  });

  it('an invalidated task is never revived (R30.14): the request is DENIED APPROVAL_INVALIDATED', async () => {
    const s = await k.submit();
    const u = await unreadable(s);
    await nonMatching('RULE-REVIVE');
    await u.fix();
    await k.govern(`update approval_tasks set status = 'INVALIDATED', invalidation_reason = 'OWNER_CHANGE' where request_id = '${s.requestId}'`);
    expect((await reeval(s.requestId)).json).toMatchObject({ result: 'DENIED', reason: 'APPROVAL_INVALIDATED' });
    expect((await k.taskOf(s.requestId))!.status).toBe('INVALIDATED');
  });

  it('an expiry time that has passed wins over a re-evaluation (R30.16): EXPIRED, with no applicability decision about changes', async () => {
    at(0);
    const s = await k.submit();
    await unreadable(s);
    await nonMatching('RULE-EXPIRE');
    at(24 * 3_600_000);
    const r = await reeval(s.requestId);
    expect(r.json).toMatchObject({ result: 'EXPIRED', request_status: 'EXPIRED' });
    expect(await k.requestOf(s.requestId)).toMatchObject({ status: 'EXPIRED', primary_reason_code: 'APPROVAL_EXPIRED' });
  });

  it('only a Reviewer, an Administrator or the use case\'s Security Owner may review; others are refused and recorded', async () => {
    const s = await k.submit();
    await unreadable(s);
    await nonMatching('RULE-AUTHZ');
    const before = await g.auditCount(`action = 'BLOCKED_REVIEW_REJECTED'`);
    for (const who of ['demo-business-owner', 'demo-data-owner', 'demo-requester', 'demo-auditor']) expect((await reeval(s.requestId, who)).status, who).toBe(403);
    expect(await g.auditCount(`action = 'BLOCKED_REVIEW_REJECTED'`)).toBeGreaterThanOrEqual(before + 4);
    for (const who of ['demo-admin', 'demo-security-owner', 'demo-reviewer']) expect((await reeval(s.requestId, who)).status, who).toBe(200);
    expect((await reeval((await k.submit()).requestId)).json.error).toBe('NOT_BLOCKED');
  });
});

describe('reviewer invalidation (R30.9, R30.17)', () => {
  it('sets the task INVALIDATED and the request DENIED APPROVAL_INVALIDATED, in one transaction with its audit event', async () => {
    const a = await k.authorized();
    await unreadable(a);
    await nonMatching('RULE-INV');
    const r = await k.gov('demo-security-owner', `blocked/${a.requestId}/invalidate`, { reason: 'Cannot confirm the policy change is unrelated' });
    expect(r.status).toBe(200);
    expect(await k.requestOf(a.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_INVALIDATED' });
    expect((await k.approvalOf(a.requestId))).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'REVIEWER' });
    const ev = (await h.owner<{ actor_id: string; payload_summary: any; ts: Date }>(`select actor_id, payload_summary, ts from audit_events where action = 'BLOCKED_REQUEST_INVALIDATED' and request_id = $1`, [a.requestId]))[0]!;
    expect(ev.actor_id).toBe(GOV.acct.security);
    expect(ev.payload_summary.reason).toMatch(/Cannot confirm/);
    expect((await k.gov('demo-security-owner', `blocked/${a.requestId}/invalidate`, { reason: 'again' })).json.error).toBe('NOT_BLOCKED');
    expect((await k.gov('demo-admin', `blocked/${a.requestId}/invalidate`, {})).status).toBe(400); // a reason is required
  });
});

describe('who sees the blocked list (object-level filtering)', () => {
  it('Reviewers, Administrators and the Security Owner see the causes; the Business Owner and requester see none', async () => {
    const s = await k.submit();
    await unreadable(s);
    await matching('RULE-VIS');
    for (const who of ['demo-reviewer', 'demo-admin', 'demo-security-owner']) {
      const st = await k.api(who, 'GET', '/api/v1/governance/state');
      expect(st.status, who).toBe(200);
      const b = st.json.blocked.find((x: any) => x.requestId === s.requestId);
      expect(b, who).toBeTruthy();
      expect(b.causes[0]).toMatchObject({ kind: 'RULE', entityId: 'RULE-VIS' });
      expect(JSON.stringify(st.json)).not.toMatch(/password|key_hash|csrf/i);
    }
    const bo = await k.api('demo-business-owner', 'GET', '/api/v1/governance/state');
    expect(bo.json.blocked).toEqual([]);
    expect((await k.api('demo-requester', 'GET', '/api/v1/governance/state')).status).toBe(403);
    expect((await k.api('demo-auditor', 'GET', '/api/v1/governance/state')).status).toBe(403);
  });
});
