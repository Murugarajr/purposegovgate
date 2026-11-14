import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { PERM_REFUND, RULE_ID, govKit } from './gov-kit';

// A-02 (task 14.6, R16.11): every governance mutation writes its Audit Event in the same transaction. If that event cannot be written
// the mutation is rejected with AUDIT_WRITE_FAILED and NOTHING changed. Each path is run with INSERT on audit_events revoked from the
// application role (the real database refuses the write), the whole governance state is compared before and after, and the same call is
// then made again with audit restored to show the path itself is sound.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
  g = govKit(h, k);
  await h.owner(`insert into accounts (id, username, display_name, password_hash, roles) values ('00000000-0000-4000-8000-0000000000b1', 'second-business-owner', 'Second Business Owner (synthetic)', 'x', '{"Business Owner"}') on conflict do nothing`);
});
afterAll(async () => {
  await g.resetBaseline();
  await g.removeTestAccounts();
  await h.close();
});
afterEach(async () => {
  await h.owner('GRANT INSERT ON audit_events TO pgg_app').catch(() => {});
  await g.resetBaseline();
});

/** Everything a governance mutation can change, in a stable order. */
async function snapshot() {
  const q = async (text: string) => JSON.stringify(await h.owner(text));
  return {
    agents: await q('select id, status from agents order by id'),
    useCases: await q('select id, status, risk_tier, version, name, description, intended_purpose from use_cases order by id'),
    owners: await q('select use_case_id, role, account_id from use_case_owners order by use_case_id, role'),
    permissions: await q('select id, status from permissions order by id'),
    rules: await q('select rule_id, revision, enforcement, documentation from policy_rules order by rule_id'),
    versions: await q('select version from config_versions order by version'),
    policyVersions: await q('select version from policy_versions order by version'),
    suspensions: await q('select suspension_id, resumed_at from suspensions order by suspension_id'),
    suspensionRequests: await q('select id, status from suspension_requests order by id'),
    proposals: await q('select id, status from risk_tier_proposals order by id'),
    requests: await q('select id, status, primary_reason_code from action_requests order by id'),
    tasks: await q('select id, status from approval_tasks order by id'),
    approvals: await q('select id, status from approvals order by id'),
    decisions: await q('select count(*)::int n from decisions'),
    vendors: await q('select id, description from vendors order by id'),
  };
}
const unreadable = async (id: string) => h.owner('update action_requests set scope_values = $2 where id = $1', [id, '{}']);

interface Path {
  name: string;
  /** Prepares state through real endpoints or documented setup. Runs with audit working. */
  setup?: () => Promise<any>;
  call: (ctx: any) => Promise<{ status: number; json: any }>;
  ok?: number;
}
const agentTarget = { target_type: 'AGENT', agent_id: IDS.agent, reason: 'audit test' };
const paths: Path[] = [
  { name: 'suspend an agent (with open requests to close)', setup: async () => ({ open: await k.authorized() }), call: () => k.gov('demo-admin', 'suspensions', agentTarget) },
  { name: 'suspend an Action Category', setup: async () => ({ open: await k.submit() }), call: () => k.gov('demo-admin', 'suspensions', { target_type: 'ACTION_CATEGORY', use_case_id: GOV.useCase, operation: 'FINANCIAL', reason: 'audit test' }) },
  {
    name: 'resume an agent',
    setup: async () => { await k.gov('demo-admin', 'suspensions', agentTarget); return { id: (await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null'))[0]!.suspension_id }; },
    call: (c) => k.gov('demo-admin', `suspensions/${c.id}/resume`, { reason: 'audit test' }),
  },
  { name: 'submit a Suspension Request', call: () => k.gov('demo-business-owner', 'suspension-requests', agentTarget), ok: 201 },
  {
    name: 'withdraw a Suspension Request',
    setup: async () => ({ id: (await k.gov('demo-business-owner', 'suspension-requests', agentTarget)).json.suspension_request_id }),
    call: (c) => k.gov('demo-business-owner', `suspension-requests/${c.id}/withdraw`, {}),
  },
  {
    name: 'decline a Suspension Request',
    setup: async () => ({ id: (await k.gov('demo-business-owner', 'suspension-requests', agentTarget)).json.suspension_request_id }),
    call: (c) => k.gov('demo-security-owner', `suspension-requests/${c.id}/decision`, { decision: 'DECLINE', reason: 'audit test' }),
  },
  {
    name: 'apply a Suspension Request',
    setup: async () => ({ id: (await k.gov('demo-business-owner', 'suspension-requests', agentTarget)).json.suspension_request_id, open: await k.authorized() }),
    call: (c) => k.gov('demo-security-owner', `suspension-requests/${c.id}/decision`, { decision: 'APPLY', reason: 'audit test' }),
  },
  { name: 'reassign an owner (closing open requests)', setup: async () => ({ open: await k.submit() }), call: () => k.gov('demo-admin', 'owners', { use_case_id: GOV.useCase, reason: 'audit test', assignments: [{ role: 'BUSINESS_OWNER', account_id: '00000000-0000-4000-8000-0000000000b1' }] }) },
  { name: 'revoke a Permission (closing open requests)', setup: async () => ({ open: await k.authorized() }), call: () => k.gov('demo-admin', 'permissions/revoke', { permission_id: PERM_REFUND, reason: 'audit test' }) },
  { name: 'config/apply: entity change', call: () => g.apply((d) => { d.vendors[0].description = 'audit test'; }) },
  { name: 'config/apply: rule change with Rule Applicability (closing open requests)', setup: async () => ({ open: await k.authorized() }), call: () => g.apply((d) => { g.rule(d).enforcement = { effect: 'REQUIRE_APPROVAL', approver_role: 'LEGAL_OWNER' }; }, { bumpPolicy: true }) },
  { name: 'config/apply: use-case lifecycle (closing open requests)', setup: async () => ({ open: await k.submit() }), call: () => g.apply((d) => { d.use_cases[0].status = 'SUSPENDED'; }) },
  {
    name: 'config/apply: a change that blocks a request',
    setup: async () => { const r = await k.submit(); await unreadable(r.requestId); return { r }; },
    call: () => g.apply((d) => d.policy_rules.push(g.newRule('RULE-A02', { resource: IDS.refundTool, operation: 'FINANCIAL' })), { bumpPolicy: true }),
  },
  {
    name: 'config/apply: create a risk-tier downgrade proposal',
    setup: async () => { await g.apply((d) => { d.use_cases[0].risk_tier = 'CRITICAL'; }); },
    call: () => g.apply((d) => { d.use_cases[0].risk_tier = 'HIGH'; }),
  },
  {
    name: 'approve a risk-tier downgrade',
    setup: async () => {
      await g.apply((d) => { d.use_cases[0].risk_tier = 'CRITICAL'; });
      const p = await g.apply((d) => { d.use_cases[0].risk_tier = 'HIGH'; });
      return { id: p.json.risk_tier_proposal_id, digest: p.json.proposed_change_digest };
    },
    call: (c) => k.gov('demo-reviewer', `risk-tier-proposals/${c.id}/decision`, { decision: 'APPROVE', proposed_change_digest: c.digest }),
  },
  {
    name: 'reject a risk-tier downgrade',
    setup: async () => {
      await g.apply((d) => { d.use_cases[0].risk_tier = 'CRITICAL'; });
      const p = await g.apply((d) => { d.use_cases[0].risk_tier = 'HIGH'; });
      return { id: p.json.risk_tier_proposal_id, digest: p.json.proposed_change_digest };
    },
    call: (c) => k.gov('demo-reviewer', `risk-tier-proposals/${c.id}/decision`, { decision: 'REJECT', proposed_change_digest: c.digest }),
  },
  {
    name: 're-evaluate a blocked request',
    setup: async () => { const r = await k.submit(); const orig = (await h.owner<{ scope_values: any }>('select scope_values from action_requests where id = $1', [r.requestId]))[0]!.scope_values; await unreadable(r.requestId); await g.apply((d) => d.policy_rules.push(g.newRule('RULE-A02-B', { resource: IDS.draftTool, agent: IDS.agent })), { bumpPolicy: true }); await h.owner('update action_requests set scope_values = $2 where id = $1', [r.requestId, JSON.stringify(orig)]); return { r }; },
    call: (c) => k.gov('demo-reviewer', `blocked/${c.r.requestId}/reevaluate`, {}),
  },
  {
    name: 'invalidate a blocked request',
    setup: async () => { const r = await k.submit(); await unreadable(r.requestId); await g.apply((d) => d.policy_rules.push(g.newRule('RULE-A02-C', { resource: IDS.draftTool, agent: IDS.agent })), { bumpPolicy: true }); return { r }; },
    call: (c) => k.gov('demo-reviewer', `blocked/${c.r.requestId}/invalidate`, { reason: 'audit test' }),
  },
];

describe('A-02: audit-write failure on every governance path', () => {
  it.each(paths.map((p) => [p.name, p] as const))('%s: AUDIT_WRITE_FAILED, state unchanged, and the same call succeeds once audit works', async (_name, p) => {
    const ctx = (await p.setup?.()) ?? {};
    const before = await snapshot();
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let failed;
    try {
      failed = await p.call(ctx);
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(failed.status).toBe(503);
    expect(failed.json.error).toBe('AUDIT_WRITE_FAILED');
    expect(await snapshot()).toEqual(before);
    const ok = await p.call(ctx);
    expect(ok.status, JSON.stringify(ok.json)).toBe(p.ok ?? 200);
    expect(await snapshot()).not.toEqual(before);
  }, 60_000);

  it('a refusal for lack of authority is still a refusal when the audit store is down (the attempt may go unrecorded, nothing changes)', async () => {
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    try {
      const before = await snapshot();
      const r = await k.gov('demo-business-owner', 'suspensions', agentTarget);
      expect(r.status).toBe(403);
      expect(await snapshot()).toEqual(before);
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(RULE_ID).toBeTruthy();
  });
});
