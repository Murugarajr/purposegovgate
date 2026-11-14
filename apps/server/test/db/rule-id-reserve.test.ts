import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';
import { RULE_ID, govKit } from './gov-kit';

// Review closeout 1: a removed policy-rule ID is reserved FOR EVER. The reservation is read from durable, append-only history (the removal
// audit event, Decisions and Approvals that name the ID), never from the current rules, so it holds across restarts and later configuration
// versions, and it needs no migration. An existing rule keeps being editable, with a revision that only goes up. Rejection happens before any
// write, so a document that reuses an ID applies nothing.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;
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

const ruleRows = async (id: string) => Number((await h.owner<{ n: string }>('select count(*) n from policy_rules where rule_id = $1', [id]))[0]!.n);
const revisionOf = async (id: string) => (await h.owner<{ revision: number }>('select revision from policy_rules where rule_id = $1', [id]))[0]?.revision;
const addRule = (id: string) => g.apply((d) => d.policy_rules.push(g.newRule(id, { resource: IDS.draftTool, agent: IDS.agent })), { bumpPolicy: true, reason: `add ${id}` });
const removeRule = (id: string) => g.apply((d) => { d.policy_rules = d.policy_rules.filter((r: any) => r.rule_id !== id); }, { bumpPolicy: true, reason: `remove ${id}` });
const retired = (r: { json: any }, id: string) => (r.json.problems ?? []).find((p: any) => p.code === 'RULE_ID_RETIRED' && p.key === id);

describe('a removed rule ID can never be used again', () => {
  it('after removal the ID is gone from the current rules, yet reuse is refused; the whole document is refused and nothing is applied', async () => {
    const id = uniq('RULE-TMP');
    expect((await addRule(id)).status).toBe(200);
    expect((await removeRule(id)).status).toBe(200);
    expect(await ruleRows(id)).toBe(0); // the current rules no longer mention it
    const v0 = (await g.config()).config_version;
    const vendorBefore = (await h.owner<{ description: string }>('select description from vendors limit 1'))[0]!.description;
    const r = await g.apply((d) => {
      d.policy_rules.push(g.newRule(id, { resource: IDS.draftTool, agent: IDS.agent }));
      d.vendors[0].description = 'MUST NOT BE APPLIED'; // a valid change in the same document
    }, { bumpPolicy: true });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe('CONFIG_REJECTED');
    expect(retired(r, id)).toMatchObject({ code: 'RULE_ID_RETIRED', section: 'policy_rules' });
    expect(retired(r, id).message).toMatch(/can never be used again/);
    expect(await ruleRows(id)).toBe(0);
    expect((await g.config()).config_version).toBe(v0);
    expect((await h.owner<{ description: string }>('select description from vendors limit 1'))[0]!.description).toBe(vendorBefore);
    // The rejection is repeatable, and a NEW ID is fine.
    expect((await addRule(id)).status).toBe(422);
    expect((await addRule(uniq('RULE-NEW'))).status).toBe(200);
  });

  it('survives a restart and later configuration versions: a fresh server and connection pool read the same durable history', async () => {
    const id = uniq('RULE-RESTART');
    await addRule(id);
    await removeRule(id);
    for (let i = 0; i < 3; i++) expect((await g.apply((d) => { d.vendors[0].description = `later version ${i}`; })).status).toBe(200); // later config versions
    const h2 = await startHarness(); // "restart": a new application instance and a new pool
    try {
      const k2 = refundKit(h2);
      const g2 = govKit(h2, k2);
      const r = await g2.apply((d) => d.policy_rules.push(g2.newRule(id, { resource: IDS.draftTool, agent: IDS.agent })), { bumpPolicy: true });
      expect(r.status).toBe(422);
      expect(retired(r, id)).toBeTruthy();
      expect(await ruleRows(id)).toBe(0);
    } finally {
      await h2.close();
    }
  });

  it('the preview reports it too, without applying anything', async () => {
    const id = uniq('RULE-PREVIEW');
    await addRule(id);
    await removeRule(id);
    const cur = await g.config();
    const doc = structuredClone(cur.document);
    doc.policy_rules.push(g.newRule(id, { resource: IDS.draftTool, agent: IDS.agent }));
    doc.policy_version = g.nextPolicyVersion();
    const r = await k.gov('demo-admin', 'config/diff', { document: doc });
    expect(r.status).toBe(200);
    expect(r.json.problems.map((p: any) => p.code)).toContain('RULE_ID_RETIRED');
    expect((await g.config()).config_version).toBe(cur.config_version);
  });

  it('is enforced from Decisions and Approvals too: a rule deleted by some other route, leaving no removal event, is still reserved', async () => {
    const id = uniq('RULE-HISTORIC');
    await addRule(id); // matches the draft tool for this agent only: not the refund
    const rule = g.newRule(id, { resource: IDS.refundTool, operation: 'FINANCIAL' });
    // A rule that governs a refund, added directly in the database (setup), so a new request records it in its Applicable Rule Set.
    await k.govern(`insert into policy_rules (rule_id, revision, scope_agent, scope_use_case, scope_purpose, scope_resource, scope_operation, scope_environment, enforcement, documentation)
      values ('${id}-GOV', 1, '*', '*', '*', '${IDS.refundTool}', 'FINANCIAL', '*', '{"effect":"REQUIRE_APPROVAL","approver_role":"BUSINESS_OWNER"}', 'setup')`);
    const governed = await k.authorized();
    expect((await h.owner<{ n: string }>(`select count(*) n from decisions where request_id = $1 and applicable_rule_set @> '[{"ruleId":"${id}-GOV"}]'`, [governed.requestId]))[0]!.n).toBe('1');
    await k.govern(`delete from policy_rules where rule_id = '${id}-GOV'`); // no CONFIG_ENTITY_REMOVED event exists for it
    expect(Number((await h.owner<{ n: string }>(`select count(*) n from audit_events where action = 'CONFIG_ENTITY_REMOVED' and resource_id = '${id}-GOV'`))[0]!.n)).toBe(0);
    const r = await g.apply((d) => d.policy_rules.push({ ...rule, rule_id: `${id}-GOV` }), { bumpPolicy: true });
    expect(r.status).toBe(422);
    expect(retired(r, `${id}-GOV`)).toBeTruthy();
    expect(retired(r, `${id}-GOV`).message).toMatch(/earlier Decisions or Approvals name it/);
  });
});

describe('an existing rule keeps working: monotonic revisions, and historical references survive', () => {
  it('revisions only go up with each enforcement change; a documentation edit leaves the revision alone', async () => {
    const id = uniq('RULE-REV');
    await addRule(id);
    expect(await revisionOf(id)).toBe(1);
    expect((await g.apply((d) => { g.rule(d, id).enforcement = { effect: 'REQUIRE_APPROVAL', approver_role: 'DATA_OWNER' }; }, { bumpPolicy: true })).status).toBe(200);
    expect(await revisionOf(id)).toBe(2);
    expect((await g.apply((d) => { g.rule(d, id).enforcement = { effect: 'DENY' }; }, { bumpPolicy: true })).status).toBe(200);
    expect(await revisionOf(id)).toBe(3);
    expect((await g.apply((d) => { g.rule(d, id).documentation = 'Clarified wording only.'; })).status).toBe(200);
    expect(await revisionOf(id)).toBe(3);
    // A stale revision is still refused, and a lower one cannot be written.
    const stale = await g.apply((d) => { g.rule(d, id).revision = 1; g.rule(d, id).documentation = 'x'; });
    expect(stale.status).toBe(409);
    expect(stale.json.problems.map((p: any) => p.code)).toContain('STALE_RULE');
    expect(await revisionOf(id)).toBe(3);
  });

  it('removing a rule that governed requests keeps every historical reference, and the ID stays reserved', async () => {
    const governed = await k.authorized();
    const decisionIds = async () => (await h.owner<{ id: string }>(`select id from decisions where applicable_rule_set @> '[{"ruleId":"${RULE_ID}"}]' order by id`)).map((r) => r.id);
    const approvalIds = async () => (await h.owner<{ id: string }>(`select id from approvals where applicable_rule_set @> '[{"ruleId":"${RULE_ID}"}]' order by id`)).map((r) => r.id);
    const d0 = await decisionIds();
    const a0 = await approvalIds();
    expect(d0.length).toBeGreaterThan(0);
    expect((await removeRule(RULE_ID)).status).toBe(200);
    for (const x of d0) expect(await decisionIds()).toContain(x);
    for (const x of a0) expect(await approvalIds()).toContain(x);
    expect(await k.requestOf(governed.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_POLICY_CHANGED' });
    // Putting the original ID back would give old (RULE-FINANCIAL-APPROVAL, 1) references a second meaning: refused.
    const back = await g.apply((d) => d.policy_rules.push(g.newRule(RULE_ID, { operation: 'FINANCIAL' }, { effect: 'REQUIRE_APPROVAL', approver_role: 'BUSINESS_OWNER' })), { bumpPolicy: true });
    expect(back.status).toBe(422);
    expect(retired(back, RULE_ID)).toBeTruthy();
    expect(await ruleRows(RULE_ID)).toBe(0);
  });
});
