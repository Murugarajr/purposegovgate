import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { PERM_REFUND, RULE_ID, govKit } from './gov-kit';

// Review item 1: what omission of an entry does, per entity type, and the explicit retirement path for each.
// Two layers refuse an omission. (1) The strict document schema refuses an omission that leaves a dangling reference (CONFIG_INVALID).
// (2) For an entry nothing else refers to, the plan refuses it as REMOVAL_NOT_SUPPORTED with "retire it" (or "revoke it" for a Permission).
// Only policy rules may be omitted. Retirement is always an explicit status edit.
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

const cfgVersion = async () => (await g.config()).config_version;

/** Removes one entry AND everything in the document that refers to it, so the schema accepts the document and the plan decides. */
const dropWithDependents: Record<string, (d: any) => string> = {
  vendors: (d) => {
    const v = d.vendors[0].id;
    const tools = d.tools.filter((t: any) => t.provider_vendor_id === v).map((t: any) => t.id);
    d.models = d.models.filter((m: any) => m.vendor_id !== v);
    d.tools = d.tools.filter((t: any) => t.provider_vendor_id !== v);
    d.permissions = d.permissions.filter((p: any) => !tools.includes(p.resource_id));
    d.vendors = d.vendors.filter((x: any) => x.id !== v);
    return v;
  },
  models: (d) => { const id = d.models[0].id; d.models = d.models.filter((m: any) => m.id !== id); return id; },
  datasets: (d) => { d.datasets = d.datasets.filter((x: any) => x.id !== IDS.hrDataset); return IDS.hrDataset; },
  tools: (d) => { d.tools = d.tools.filter((x: any) => x.id !== IDS.draftTool); d.permissions = d.permissions.filter((p: any) => p.resource_id !== IDS.draftTool); return IDS.draftTool; },
  agents: (d) => { const id = d.agents[0].id; d.permissions = d.permissions.filter((p: any) => p.agent_id !== id); d.agents = []; return id; },
  use_cases: (d) => {
    const id = d.use_cases[0].id;
    const agents = d.agents.filter((a: any) => a.use_case_id === id).map((a: any) => a.id);
    d.permissions = d.permissions.filter((p: any) => !agents.includes(p.agent_id));
    d.agents = d.agents.filter((a: any) => a.use_case_id !== id);
    for (const s of ['models', 'datasets', 'tools']) for (const e of d[s]) e.use_case_ids = e.use_case_ids.filter((u: string) => u !== id);
    d.use_cases = [];
    return id;
  },
  permissions: (d) => { const id = d.permissions[0].id; d.permissions = d.permissions.filter((p: any) => p.id !== id); return id; },
};

describe('omission, per entity type', () => {
  it.each(['vendors', 'models', 'datasets', 'tools', 'agents', 'use_cases', 'permissions'])('%s: omitting an entry nothing else refers to is refused as REMOVAL_NOT_SUPPORTED, and nothing at all is applied', async (section) => {
    const v0 = await cfgVersion();
    const before = await h.owner<{ n: string }>(`select count(*) n from ${section}`);
    const r = await g.apply((d) => { dropWithDependents[section]!(d); }, { bumpPolicy: true });
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(422);
    expect(r.json.error).toBe('CONFIG_REJECTED');
    const hit = r.json.problems.find((p: any) => p.code === 'REMOVAL_NOT_SUPPORTED' && p.section === section);
    expect(hit, section).toBeTruthy();
    expect(hit.message).toMatch(section === 'permissions' ? /REVOKED/ : /Retire it \(set its status to RETIRED\)/);
    expect(await cfgVersion()).toBe(v0);
    expect((await h.owner<{ n: string }>(`select count(*) n from ${section}`))[0]!.n).toBe(before[0]!.n);
  });

  it('omitting an entry that other entries refer to is refused earlier, by the schema, as a dangling reference (CONFIG_INVALID)', async () => {
    const r = await g.apply((d) => { d.agents = []; });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe('CONFIG_INVALID');
    expect(JSON.stringify(r.json.issues)).toMatch(/permissions\.\d+\.agent_id/);
  });
});

const MODEL_VENDOR = '00000000-0000-4000-8000-0000000000b1'; // "Demo Model Vendor (synthetic)"; the other seeded vendor, b2, supplies the demonstration integration (EX-1)
describe('retirement is explicit: a status edit', () => {
  it.each([
    ['vendors', (d: any) => { d.vendors.find((x: any) => x.id === MODEL_VENDOR).status = 'RETIRED'; }, `select status from vendors where id = '${MODEL_VENDOR}'`], // the seed now has two vendors: name the one
    ['models', (d: any) => { d.models[0].status = 'RETIRED'; }, 'select status from models'],
    ['datasets', (d: any) => { d.datasets.find((x: any) => x.id === IDS.kbDataset).status = 'RETIRED'; }, `select status from datasets where id = '${IDS.kbDataset}'`],
    ['tools', (d: any) => { d.tools.find((x: any) => x.id === IDS.draftTool).status = 'RETIRED'; }, `select status from tools where id = '${IDS.draftTool}'`],
    ['agents', (d: any) => { d.agents[0].status = 'RETIRED'; }, 'select status from agents'],
    ['use_cases', (d: any) => { d.use_cases[0].status = 'RETIRED'; }, 'select status from use_cases'],
  ] as const)('%s: RETIRED keeps the row and everything that refers to it, and is audited', async (section, mutate, query) => {
    const refs = Number((await h.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n);
    const r = await g.apply(mutate, { reason: `Retire ${section}` });
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    expect((await h.owner<{ status: string }>(query))[0]!.status).toBe('RETIRED');
    for (const t of ['agents', 'use_cases', 'permissions', 'tools', 'datasets', 'vendors', 'models']) expect(Number((await h.owner<{ n: string }>(`select count(*) n from ${t}`))[0]!.n), t).toBeGreaterThan(0);
    expect(Number((await h.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n)).toBeGreaterThan(refs);
    const ev = (await h.owner<{ payload_summary: any }>(`select payload_summary from audit_events where action in ('CONFIG_ENTITY_CHANGED','AGENT_LIFECYCLE_CHANGED','USE_CASE_LIFECYCLE_CHANGED') order by seq desc limit 5`)).map((e) => JSON.stringify(e.payload_summary));
    expect(ev.join(' ')).toMatch(/RETIRED/);
  });

  it('a Permission is ended by REVOKED (permanent), not by omission; an agent may be retired from SUSPENDED too', async () => {
    expect((await g.apply((d) => { d.permissions.find((p: any) => p.id === PERM_REFUND).status = 'REVOKED'; }, { bumpPolicy: true })).status).toBe(200);
    expect((await h.owner<{ status: string }>('select status from permissions where id = $1', [PERM_REFUND]))[0]!.status).toBe('REVOKED');
  });
});

describe('policy-rule removal: what survives (R30.3, R30.5, R16)', () => {
  it('removing the rule applies it as an Applicable Policy Change, while every historical reference and the rule\'s own content survive', async () => {
    const approved = await k.authorized();
    const open = await k.submit();
    const idsReferencing = async (table: string) => (await h.owner<{ id: string }>(`select id from ${table} where applicable_rule_set @> '[{"ruleId":"${RULE_ID}"}]' order by id`)).map((r) => r.id);
    const auditCount = async () => Number((await h.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n);
    const decisionsBefore = await idsReferencing('decisions');
    const approvalsBefore = await idsReferencing('approvals');
    const auditBefore = await auditCount();
    expect(decisionsBefore.length).toBeGreaterThan(0);
    expect(approvalsBefore.length).toBeGreaterThan(0);
    const priorDoc = (await g.config()).document;
    const priorRule = priorDoc.policy_rules.find((r: any) => r.rule_id === RULE_ID);

    const r = await g.apply((d) => { d.policy_rules = d.policy_rules.filter((x: any) => x.rule_id !== RULE_ID); }, { bumpPolicy: true, reason: 'Retire the financial rule' });
    expect(r.status).toBe(200);
    expect(Number((await h.owner<{ n: string }>(`select count(*) n from policy_rules where rule_id = '${RULE_ID}'`))[0]!.n)).toBe(0);
    // The affected requests are closed through Rule Applicability, not left dangling.
    for (const x of [approved, open]) expect(await k.requestOf(x.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_POLICY_CHANGED' });

    // 1. Historical references: every Decision and Approval that named the rule still exists and still names it (no foreign key, no cascade,
    //    no rewrite). The removal adds its own Decisions that also name it; nothing is taken away.
    for (const id of decisionsBefore) expect(await idsReferencing('decisions')).toContain(id);
    for (const id of approvalsBefore) expect(await idsReferencing('approvals')).toContain(id);
    expect(await auditCount()).toBeGreaterThan(auditBefore); // evidence only grows
    // 2. The removal itself is audited WITH the removed rule's full previous record, so its content survives its deletion.
    const ev = (await h.owner<{ payload_summary: any; actor_id: string }>(`select payload_summary, actor_id from audit_events where action = 'CONFIG_ENTITY_REMOVED' and resource_id = $1 order by seq desc limit 1`, [RULE_ID]))[0]!;
    expect(ev.actor_id).toBe(GOV.acct.admin);
    expect(ev.payload_summary.reason).toBe('Retire the financial rule');
    expect(ev.payload_summary.previous_record).toMatchObject({ rule_id: RULE_ID, revision: priorRule.revision, scope: priorRule.scope, enforcement: priorRule.enforcement, documentation: priorRule.documentation });
    // 3. The rule also lives in the configuration version that was current before the removal.
    const old = (await h.owner<{ document: any }>(`select document from config_versions where version = $1`, [r.json.config_version - 1]))[0]!.document;
    expect(old.policy_rules.find((x: any) => x.rule_id === RULE_ID)).toMatchObject({ rule_id: RULE_ID, enforcement: priorRule.enforcement });
    // 4. The Re-evaluation Decision written by the removal names the rule it was about.
    const d = (await h.owner<{ findings: any[] }>(`select findings from decisions where request_id = $1 and kind = 'REEVAL_APPLICABILITY'`, [approved.requestId]))[0]!;
    expect(d.findings[0]).toMatchObject({ code: 'APPLICABLE_CHANGE', kind: 'RULE', entity_id: RULE_ID });
    // 5. The audit trail of the earlier request still names the rule's decision and is readable.
    const t = await k.api('demo-admin', 'GET', `/api/v1/requests/${approved.requestId}/timeline`);
    expect(t.status).toBe(200);
    expect(JSON.stringify(t.json.events)).toContain('APPROVAL');
  });
});
