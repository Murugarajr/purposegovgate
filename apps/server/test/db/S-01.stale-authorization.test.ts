import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { PERM_REFUND, PERM_TICKETS, RULE_ID, govKit } from './gov-kit';

// S-01, S-02 and S-04 (task 14.3), through the REAL endpoints: `permissions/revoke` and `config/apply`. These replace the S2 versions that
// changed state with a test helper. The S2 helper-based tests stay as defence in depth: they prove that execute's own full revalidation
// still denies when a change reaches the database by any other route.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
  g = govKit(h, k);
});
afterAll(async () => {
  await g.resetBaseline();
  await h.close();
});
afterEach(async () => g.resetBaseline());

async function openStates() {
  const awaiting = await k.submit();
  const authorized = await k.authorized();
  const executed = await k.authorized();
  expect((await k.execute(executed.requestId, executed.ref)).json.status).toBe('EXECUTED');
  return { awaiting, authorized, executed };
}
async function expectPolicyDenied(r: { requestId: string }) {
  expect(await k.requestOf(r.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_POLICY_CHANGED' });
  const t = await k.taskOf(r.requestId);
  const a = await k.approvalOf(r.requestId);
  if (a) expect(a).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'APPLICABLE_POLICY_CHANGE' });
  else expect(t).toMatchObject({ status: 'INVALIDATED' });
}
async function expectUntouched(r: { requestId: string }, status: string) {
  expect((await k.requestOf(r.requestId))!.status).toBe(status);
}

describe('S-01: Permission revoked after approval (R13.1, R30.6, R8.9)', () => {
  it('the real revoke endpoint invalidates every open request the Permission authorizes, with a Decision that records its Findings and Rule Scope values, and an executed request keeps its evidence', async () => {
    const s = await openStates();
    const before = await g.config();
    const r = await k.gov('demo-admin', 'permissions/revoke', { permission_id: PERM_REFUND, reason: 'Contract ended' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: 'REVOKED', config_version: before.config_version + 1 });
    expect(r.json.denied_requests).toBeGreaterThanOrEqual(2);
    await expectPolicyDenied(s.awaiting);
    await expectPolicyDenied(s.authorized);
    expect((await k.requestOf(s.executed.requestId))!.status).toBe('EXECUTED');
    expect((await k.approvalOf(s.executed.requestId))!.status).toBe('CONSUMED');
    expect(await k.refundRows(s.executed.requestId)).toBe(1);
    // The execute that follows reports the recorded terminal result, and nothing runs (R31.2).
    expect((await k.execute(s.authorized.requestId, s.authorized.ref)).json).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_POLICY_CHANGED' });
    expect(await k.refundRows(s.authorized.requestId)).toBe(0);
    // The mutation recorded a REEVAL_APPLICABILITY Decision with the findings and the scope values it used (R30.11).
    const d = (await h.owner<{ decision: string; primary_code: string; findings: any[]; rule_scope_values: any; decided_by: string }>(
      `select decision, primary_code, findings, rule_scope_values, decided_by from decisions where request_id = $1 and kind = 'REEVAL_APPLICABILITY'`, [s.authorized.requestId]))[0]!;
    expect(d).toMatchObject({ decision: 'DENY', primary_code: 'APPROVAL_POLICY_CHANGED', decided_by: 'POLICY_ENGINE' });
    expect(d.findings[0]).toMatchObject({ code: 'APPLICABLE_CHANGE', kind: 'PERMISSION', entity_id: PERM_REFUND });
    expect(d.rule_scope_values).toMatchObject({ agent: IDS.agent, operation: 'FINANCIAL' });
    // A new request is denied for lack of a Permission, and the audit trail names who revoked what and why.
    const fresh = await h.post(k.refundBody(), { ref: await h.ref() });
    expect(fresh.json.decision).toBe('DENY');
    const ev = (await h.owner<{ actor_id: string; payload_summary: any }>(`select actor_id, payload_summary from audit_events where action = 'PERMISSION_REVOKED' order by seq desc limit 1`))[0]!;
    expect(ev.actor_id).toBe(GOV.acct.admin);
    expect(ev.payload_summary).toMatchObject({ reason: 'Contract ended', previous_status: 'ACTIVE' });
  });

  it('a Permission that does not authorize the open refund requests leaves them alone', async () => {
    const s = await openStates();
    const r = await k.gov('demo-admin', 'permissions/revoke', { permission_id: PERM_TICKETS, reason: 'Retire ticket reads' });
    expect(r.status).toBe(200);
    expect(r.json.denied_requests).toBe(0);
    await expectUntouched(s.awaiting, 'AWAITING_APPROVAL');
    await expectUntouched(s.authorized, 'AUTHORIZED');
  });

  it('is Administrator-only, needs a reason, cannot be repeated, and a revoked Permission is never reinstated', async () => {
    for (const who of ['demo-business-owner', 'demo-security-owner', 'demo-reviewer']) expect((await k.gov(who, 'permissions/revoke', { permission_id: PERM_REFUND, reason: 'x' })).status, who).toBe(403);
    expect((await k.gov('demo-admin', 'permissions/revoke', { permission_id: PERM_REFUND })).status).toBe(400);
    expect((await k.gov('demo-admin', 'permissions/revoke', { permission_id: '00000000-0000-4000-8000-0000000000ee', reason: 'x' })).status).toBe(404);
    expect((await k.gov('demo-admin', 'permissions/revoke', { permission_id: PERM_REFUND, reason: 'ok' })).status).toBe(200);
    expect((await k.gov('demo-admin', 'permissions/revoke', { permission_id: PERM_REFUND, reason: 'again' })).json.error).toBe('ALREADY_REVOKED');
    const back = await g.apply((d) => { d.permissions.find((p: any) => p.id === PERM_REFUND).status = 'ACTIVE'; }, { bumpPolicy: true });
    expect(back.status).toBe(422);
    expect(back.json.problems.map((p: any) => p.code)).toContain('REVOCATION_PERMANENT');
  });

  it('revoking through config/apply has the same effect as the dedicated endpoint (R30.6)', async () => {
    const s = await openStates();
    const r = await g.apply((d) => { d.permissions.find((p: any) => p.id === PERM_REFUND).status = 'REVOKED'; }, { bumpPolicy: true, reason: 'Revoke through apply' });
    expect(r.status).toBe(200);
    await expectPolicyDenied(s.awaiting);
    await expectPolicyDenied(s.authorized);
  });
});

describe('S-02: rule changes and Rule Applicability (R30.3 to R30.7)', () => {
  it('a NEW rule whose scope matches an open request is an Applicable Policy Change although the rule is not in its Applicable Rule Set (R30.4)', async () => {
    const s = await openStates();
    const r = await g.apply((d) => d.policy_rules.push(g.newRule('RULE-NEW-REFUND', { resource: IDS.refundTool, operation: 'FINANCIAL' })), { bumpPolicy: true });
    expect(r.status).toBe(200);
    await expectPolicyDenied(s.awaiting);
    await expectPolicyDenied(s.authorized);
    expect((await k.requestOf(s.executed.requestId))!.status).toBe('EXECUTED');
  });

  it('a wildcard "*" rule matches every request, an exact rule for another resource matches none (R30.1)', async () => {
    const s = await openStates();
    const unrelated = await g.apply((d) => d.policy_rules.push(g.newRule('RULE-OTHER', { resource: IDS.draftTool, agent: IDS.agent })), { bumpPolicy: true });
    expect(unrelated.status).toBe(200);
    expect(unrelated.json.denied_requests).toBe(0);
    await expectUntouched(s.awaiting, 'AWAITING_APPROVAL');
    await expectUntouched(s.authorized, 'AUTHORIZED');
    const wild = await g.apply((d) => d.policy_rules.push(g.newRule('RULE-WILD', {}, { effect: 'REQUIRE_APPROVAL', approver_role: 'DATA_OWNER' })), { bumpPolicy: true });
    expect(wild.status).toBe(200);
    await expectPolicyDenied(s.awaiting);
    await expectPolicyDenied(s.authorized);
  });

  it('a changed enforcement of a rule in the Applicable Rule Set is APPLICABLE, and the rule revision increments (R30.5)', async () => {
    const s = await openStates();
    const r = await g.apply((d) => { g.rule(d).enforcement = { effect: 'REQUIRE_APPROVAL', approver_role: 'LEGAL_OWNER' }; }, { bumpPolicy: true });
    expect(r.status).toBe(200);
    await expectPolicyDenied(s.awaiting);
    await expectPolicyDenied(s.authorized);
    expect((await h.owner<{ revision: number }>(`select revision from policy_rules where rule_id = $1`, [RULE_ID]))[0]!.revision).toBe(2);
  });

  it('removing a rule in the Applicable Rule Set is APPLICABLE (R30.5)', async () => {
    const s = await openStates();
    const r = await g.apply((d) => { d.policy_rules = d.policy_rules.filter((x: any) => x.rule_id !== RULE_ID); }, { bumpPolicy: true });
    expect(r.status).toBe(200);
    await expectPolicyDenied(s.awaiting);
    await expectPolicyDenied(s.authorized);
    expect(Number((await h.owner<{ n: string }>(`select count(*) n from policy_rules where rule_id = $1`, [RULE_ID]))[0]!.n)).toBe(0);
  });

  it('REGRESSION (accepted interpretation): narrowing the governing rule\'s scope AWAY from an open request is still an Applicable Policy Change, because the previous scope matched (R30.3)', async () => {
    const s = await openStates();
    const r = await g.apply((d) => { g.rule(d).scope.operation = 'DESTRUCTIVE'; g.rule(d).scope.resource = IDS.draftTool; }, { bumpPolicy: true, reason: 'Narrow the rule' });
    expect(r.status).toBe(200);
    await expectPolicyDenied(s.awaiting);
    await expectPolicyDenied(s.authorized);
    expect((await k.requestOf(s.executed.requestId))!.status).toBe('EXECUTED');
  });

  it('a documentation-only edit leaves every approval valid, adds an audit event, and changes neither the revision nor the Policy Version (R30.7)', async () => {
    const s = await openStates();
    const pvBefore = (await h.owner<{ version: string }>(`select version from policy_versions order by created_at desc, version desc limit 1`))[0]!.version;
    const r = await g.apply((d) => { g.rule(d).documentation = 'Reworded: money movements need the Business Owner.'; });
    expect(r.status).toBe(200);
    expect(r.json.denied_requests).toBe(0);
    await expectUntouched(s.awaiting, 'AWAITING_APPROVAL');
    await expectUntouched(s.authorized, 'AUTHORIZED');
    expect((await h.owner<{ revision: number; documentation: string }>(`select revision, documentation from policy_rules where rule_id = $1`, [RULE_ID]))[0]).toMatchObject({ revision: 1, documentation: 'Reworded: money movements need the Business Owner.' });
    expect((await h.owner<{ version: string }>(`select version from policy_versions order by created_at desc, version desc limit 1`))[0]!.version).toBe(pvBefore);
    expect(await g.auditCount(`action = 'RULE_DOCUMENTATION_EDITED' and resource_id = '${RULE_ID}'`)).toBeGreaterThan(0);
    // The approved request still executes.
    expect((await k.execute(s.authorized.requestId, s.authorized.ref)).json.status).toBe('EXECUTED');
  });

  it('a rule or Permission change that does not change policy_version is refused; so is a stale rule revision', async () => {
    const r = await g.apply((d) => d.policy_rules.push(g.newRule('RULE-NOPV', { resource: IDS.draftTool })));
    expect(r.status).toBe(422);
    expect(r.json.problems.map((p: any) => p.code)).toContain('POLICY_VERSION_UNCHANGED');
    const stale = await g.apply((d) => { g.rule(d).revision = 7; g.rule(d).documentation = 'x'; });
    expect(stale.status).toBe(409);
    expect(stale.json.problems.map((p: any) => p.code)).toContain('STALE_RULE');
    expect(await g.count(`select count(*) n from policy_rules where rule_id = 'RULE-NOPV'`)).toBe(0);
  });
});

describe('S-04: a Resource retired after approval (R13.8)', () => {
  it('retiring the tool through config/apply does not discard the approval, and the approved execute is then denied by full revalidation: RESOURCE_VERSION_CHANGED, no effect', async () => {
    const s = await k.authorized();
    const r = await g.apply((d) => { d.tools.find((t: any) => t.id === IDS.refundTool).status = 'RETIRED'; });
    expect(r.status).toBe(200);
    expect((await k.requestOf(s.requestId))!.status).toBe('AUTHORIZED'); // not an Applicable Policy Change: revalidation decides at execution
    const e = await k.execute(s.requestId, s.ref);
    expect(e.json).toMatchObject({ status: 'DENIED', primary_reason_code: 'RESOURCE_VERSION_CHANGED' });
    expect(await k.refundRows(s.requestId)).toBe(0);
  });
});
