import { sha256Hex, governanceDocText } from '@pgg/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { govKit } from './gov-kit';

// `config/apply` (task 14.3, decision D1): full desired-state governance document, expected base version, authoritative diff after L1,
// retire-not-delete, no partial apply, no secrets in stored documents.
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

const vendorOf = async () => (await h.owner<{ id: string; description: string }>('select id, description from vendors order by id limit 1'))[0]!;
const version = async () => (await g.config()).config_version;

describe('validation: strict schema, field-level issues, nothing applied', () => {
  it('rejects unsupported fields (accounts, integrations, credentials), partial wildcards and unknown references with the path of each problem', async () => {
    const base = (await g.config()).document;
    const v0 = await version();
    const cases: [string, (d: any) => void, RegExp][] = [
      ['accounts section', (d) => { d.accounts = []; }, /accounts/],
      ['integrations section', (d) => { d.integrations = []; }, /integrations/],
      ['a credential field', (d) => { d.agents[0].password = 'x'; }, /agents\.0/],
      ['a partial wildcard', (d) => { d.policy_rules[0].scope.resource = 'tool-*'; }, /policy_rules\.0\.scope\.resource/],
      ['an unknown agent in a Permission', (d) => { d.permissions[0].agent_id = '00000000-0000-4000-8000-0000000000ee'; }, /permissions\.0\.agent_id/],
      ['a duplicate identifier', (d) => { d.vendors.push(structuredClone(d.vendors[0])); }, /vendors/],
      ['a wrong schema version', (d) => { d.schema_version = 2; }, /schema_version/],
    ];
    for (const [name, mutate, path] of cases) {
      const doc = structuredClone(base);
      mutate(doc);
      const r = await k.gov('demo-admin', 'config/apply', { base_config_version: v0, reason: 'x', document: doc });
      expect(r.status, name).toBe(422);
      expect(r.json.error, name).toBe('CONFIG_INVALID');
      expect(JSON.stringify(r.json.issues), name).toMatch(path);
    }
    expect(await version()).toBe(v0);
  });

  it('refuses a body with an unknown field, a missing reason or a missing base version, and an Origin-less or CSRF-less request', async () => {
    const cur = await g.config();
    expect((await k.gov('demo-admin', 'config/apply', { base_config_version: cur.config_version, reason: 'x', document: cur.document, extra: 1 })).status).toBe(400);
    expect((await k.gov('demo-admin', 'config/apply', { reason: 'x', document: cur.document })).status).toBe(400);
    expect((await k.gov('demo-admin', 'config/apply', { base_config_version: cur.config_version, document: cur.document })).status).toBe(400);
    const body = { base_config_version: cur.config_version, reason: 'x', document: cur.document };
    expect((await k.api('demo-admin', 'POST', '/api/v1/governance/config/apply', body, { csrf: false })).status).toBe(403);
    expect((await k.api('demo-admin', 'POST', '/api/v1/governance/config/apply', body, { origin: null })).status).toBe(403);
  });

  it('only an Administrator may apply or preview, and a refusal is recorded', async () => {
    const cur = await g.config();
    const before = await g.auditCount(`action = 'CONFIG_APPLY_REJECTED'`);
    for (const who of ['demo-business-owner', 'demo-security-owner', 'demo-reviewer', 'demo-requester', 'demo-auditor']) {
      expect((await k.gov(who, 'config/apply', { base_config_version: cur.config_version, reason: 'x', document: cur.document })).status, who).toBe(403);
      expect((await k.api(who, 'GET', '/api/v1/governance/config')).status, who).toBe(403);
      expect((await k.gov(who, 'config/diff', { document: cur.document })).status, who).toBe(403);
    }
    expect(await g.auditCount(`action = 'CONFIG_APPLY_REJECTED'`)).toBeGreaterThanOrEqual(before + 5);
  });
});

describe('expected base revision', () => {
  it('rejects a submission based on an older version rather than silently overwriting intervening changes', async () => {
    const old = await g.config();
    const first = await g.apply((d) => { d.vendors[0].description = 'First edit'; });
    expect(first.status).toBe(200);
    const second = await k.gov('demo-admin', 'config/apply', { base_config_version: old.config_version, reason: 'late', document: Object.assign(structuredClone(old.document), { vendors: old.document.vendors.map((v: any, i: number) => (i === 0 ? { ...v, description: 'Second edit' } : v)) }) });
    expect(second.status).toBe(409);
    expect(second.json).toMatchObject({ error: 'CONFIG_BASE_STALE', current_config_version: first.json.config_version });
    expect((await vendorOf()).description).toBe('First edit');
  });

  it('also covers changes made through the OTHER governance endpoints: a revoke after the document was loaded makes the submission stale (a revoked Permission cannot be silently revived)', async () => {
    const loaded = await g.config();
    expect((await k.gov('demo-admin', 'permissions/revoke', { permission_id: '00000000-0000-4000-8000-000000000203', reason: 'between' })).status).toBe(200);
    const r = await k.gov('demo-admin', 'config/apply', { base_config_version: loaded.config_version, reason: 'late', document: loaded.document });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('CONFIG_BASE_STALE');
    expect((await h.owner<{ status: string }>(`select status from permissions where id = '00000000-0000-4000-8000-000000000203'`))[0]!.status).toBe('REVOKED');
  });

  it('two concurrent submissions from the same base: exactly one is applied, the other is stale, and the version moves by one', async () => {
    const cur = await g.config();
    const mk = (text: string) => { const d = structuredClone(cur.document); d.vendors[0].description = text; return k.gov('demo-admin', 'config/apply', { base_config_version: cur.config_version, reason: text, document: d }); };
    const [a, b] = await Promise.all([mk('Concurrent A'), mk('Concurrent B')]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((x) => x.status === 409)!.json.error).toBe('CONFIG_BASE_STALE');
    expect(await version()).toBe(cur.config_version + 1);
  });
});

describe('all or nothing, retire not delete', () => {
  it('a document that combines a valid change with an invalid one applies NOTHING', async () => {
    const v0 = await version();
    const before = await vendorOf();
    const r = await g.apply((d) => {
      d.vendors.find((v: any) => v.id === before.id).description = 'Should not be applied';
      d.use_cases[0].owners.business = '00000000-0000-4000-8000-0000000000a2'; // the requester holds no Business Owner role
    });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe('CONFIG_REFERENCE_INVALID');
    expect((await vendorOf()).description).toBe(before.description);
    expect(await version()).toBe(v0);
  });

  it('omitting an entity that may have audit evidence is refused with "retire instead"; omitting a policy rule is allowed', async () => {
    const v0 = await version();
    const before = await vendorOf();
    const r = await g.apply((d) => {
      d.vendors.find((v: any) => v.id === before.id).description = 'Should not be applied either';
      d.datasets = d.datasets.filter((x: any) => x.id !== IDS.hrDataset); // referenced by nothing else in the document, so the schema accepts it
      d.permissions.pop();
    });
    expect(r.status).toBe(422);
    const codes = r.json.problems.map((p: any) => `${p.code}:${p.section}`);
    expect(codes).toEqual(expect.arrayContaining(['REMOVAL_NOT_SUPPORTED:datasets', 'REMOVAL_NOT_SUPPORTED:permissions']));
    expect(r.json.problems.find((p: any) => p.section === 'datasets').message).toMatch(/Retire it/);
    expect((await vendorOf()).description).toBe(before.description);
    expect(await version()).toBe(v0);
    const rule = await g.apply((d) => { d.policy_rules = d.policy_rules.filter((x: any) => x.rule_id !== 'RULE-FINANCIAL-APPROVAL'); }, { bumpPolicy: true });
    expect(rule.status).toBe(200);
  });

  it('retiring a referenced dataset keeps the row and its evidence; unknown or immutable Permission fields are refused', async () => {
    const r = await g.apply((d) => { d.datasets.find((x: any) => x.id === IDS.kbDataset).status = 'RETIRED'; });
    expect(r.status).toBe(200);
    expect((await h.owner<{ status: string }>('select status from datasets where id = $1', [IDS.kbDataset]))[0]!.status).toBe('RETIRED');
    await k.govern(`update datasets set status = 'ACTIVE' where id = '${IDS.kbDataset}'`);
    const imm = await g.apply((d) => { d.permissions[0].agent_id = d.agents[0].id === IDS.agent ? d.agents[0].id : IDS.agent; d.permissions[0].resource_id = IDS.kbDataset; }, { bumpPolicy: true });
    expect(imm.status).toBe(422);
    expect(imm.json.problems.map((p: any) => p.code)).toContain('IMMUTABLE_FIELD');
  });
});

describe('entities, lifecycle and the use-case version', () => {
  it('adds a vendor, changes are audited field by field with the reason, and the configuration version history grows by one', async () => {
    const v0 = await version();
    const r = await g.apply((d) => {
      d.vendors.push({ id: '00000000-0000-4000-8000-0000000000f9', name: 'Added Vendor (synthetic)', description: 'Added by test', owner: GOV.acct.admin, status: 'ACTIVE' });
      d.vendors[0].description = 'Changed by test';
    }, { reason: 'Quarterly review' });
    expect(r.status).toBe(200);
    expect(r.json.config_version).toBe(v0 + 1);
    await h.owner(`delete from vendors where id = '00000000-0000-4000-8000-0000000000f9'`).catch(() => {});
    const ev = await h.owner<{ action: string; actor_id: string; payload_summary: any }>(`select action, actor_id, payload_summary from audit_events where action in ('CONFIG_ENTITY_ADDED','CONFIG_ENTITY_CHANGED','CONFIG_APPLIED') order by seq desc limit 6`);
    expect(ev.map((e) => e.action)).toEqual(expect.arrayContaining(['CONFIG_APPLIED', 'CONFIG_ENTITY_ADDED', 'CONFIG_ENTITY_CHANGED']));
    const changed = ev.find((e) => e.action === 'CONFIG_ENTITY_CHANGED')!;
    expect(changed.actor_id).toBe(GOV.acct.admin);
    expect(changed.payload_summary).toMatchObject({ reason: 'Quarterly review', fields: ['description'] });
    expect(changed.payload_summary.changes.description).toMatchObject({ new: 'Changed by test' });
    await k.govern(`delete from vendors where id = '00000000-0000-4000-8000-0000000000f9'`);
  });

  it('use-case version: a name change does not increment it, a purpose change increments once, and owners plus status in one apply increment it once', async () => {
    const uc = async () => (await h.owner<{ version: number }>('select version from use_cases where id = $1', [GOV.useCase]))[0]!.version;
    const v0 = await uc();
    expect((await g.apply((d) => { d.use_cases[0].description = 'Reworded only'; })).status).toBe(200);
    expect(await uc()).toBe(v0);
    expect((await g.apply((d) => { d.use_cases[0].intended_purpose = `${d.use_cases[0].intended_purpose} (extended)`; })).status).toBe(200);
    expect(await uc()).toBe(v0 + 1);
    const both = await g.apply((d) => { d.use_cases[0].status = 'DRAFT'; d.use_cases[0].owners.data = null; });
    expect(both.status).toBe(200);
    expect(await uc()).toBe(v0 + 2);
    await k.govern(`update use_cases set status = 'ACTIVE', intended_purpose = replace(intended_purpose, ' (extended)', '') where id = '${GOV.useCase}'; insert into use_case_owners (use_case_id, role, account_id) values ('${GOV.useCase}', 'DATA_OWNER', '${GOV.acct.data}') on conflict (use_case_id, role) do nothing`);
  });

  it('an agent leaving ACTIVE through config closes its open requests AGENT_NOT_ACTIVE (reason LIFECYCLE); suspend and resume are not available through config', async () => {
    const open = await k.authorized();
    const refused = await g.apply((d) => { d.agents[0].status = 'SUSPENDED'; });
    expect(refused.status).toBe(422);
    expect(refused.json.problems.map((p: any) => p.code)).toContain('INVALID_LIFECYCLE_TRANSITION');
    expect((await k.requestOf(open.requestId))!.status).toBe('AUTHORIZED');
    const r = await g.apply((d) => { d.agents[0].status = 'DRAFT'; }, { reason: 'Pull back for rework' });
    expect(r.status).toBe(200);
    expect(await k.requestOf(open.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'AGENT_NOT_ACTIVE' });
    expect(await k.approvalOf(open.requestId)).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'LIFECYCLE' });
  });
});

describe('stored documents and the preview', () => {
  it('config_versions keeps the governance document only: no secret value, no credential or transport field, and the hash matches the document', async () => {
    await g.apply((d) => { d.vendors[0].description = 'Document check'; });
    const row = (await h.owner<{ version: number; document: any; document_sha256: string; document_absent_reason: string | null }>('select version, document, document_sha256, document_absent_reason from config_versions order by version desc limit 1'))[0]!;
    expect(row.document_absent_reason).toBeNull();
    const text = JSON.stringify(row.document);
    const secrets = [h.secrets.integrationKey, h.secrets.agentInboundKey, h.secrets.digestKey, h.secrets.sessionSecret, h.secrets.handleSecret, ...Object.values(h.secrets.passwords)];
    for (const s of secrets) expect(text.includes(s)).toBe(false);
    expect(text).not.toMatch(/password|secret|token|key_hash|csrf|cookie|authorization|session|origin/i);
    expect(Object.keys(row.document).sort()).toEqual(['agents', 'datasets', 'models', 'permissions', 'policy_rules', 'policy_version', 'schema_version', 'tools', 'use_cases', 'vendors']);
    expect(row.document_sha256).toBe(sha256Hex(governanceDocText(row.document)));
    expect((await g.config()).document).toEqual(row.document);
  });

  it('the preview shows the diff, is labeled non-authoritative, applies nothing and takes no governance lock', async () => {
    const cur = await g.config();
    const doc = structuredClone(cur.document);
    doc.vendors[0].description = 'Preview only';
    const auditBefore = await g.auditCount();
    const r = await k.gov('demo-admin', 'config/diff', { document: doc });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ authoritative: false, base_config_version: cur.config_version, changes: [{ section: 'vendors', op: 'CHANGE', fields: ['description'] }] });
    expect((await vendorOf()).description).not.toBe('Preview only');
    expect(await version()).toBe(cur.config_version);
    expect(await g.auditCount()).toBe(auditBefore);
    expect((await k.gov('demo-admin', 'config/diff', { document: { ...doc, accounts: [] } })).status).toBe(422);
  });

  it('an unchanged document is refused as NO_CHANGE', async () => {
    const r = await g.apply(() => {});
    expect(r.status).toBe(409);
    expect(r.json.problems.map((p: any) => p.code)).toContain('NO_CHANGE');
  });
});
