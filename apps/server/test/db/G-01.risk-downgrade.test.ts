import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/security/passwords';
import { startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { govKit } from './gov-kit';

// G-01 (task 14.5, design 4.7): a lowering of a CRITICAL risk tier is a PROPOSAL that never takes effect through config/apply. A
// different Reviewer approves it, bound to the proposal ID, the digest shown, and the base revision. Server time is controlled with the
// server-side clock seam so the 24-hour expiry is exact to the millisecond.
const T0 = new Date('2026-11-14T10:00:00.000Z');
let current = new Date(T0);
const at = (ms: number) => (current = new Date(T0.getTime() + ms));
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
const BOTH = '00000000-0000-4000-8000-0000000000b3';
beforeAll(async () => {
  h = await startHarness({ clock: () => current });
  k = refundKit(h);
  g = govKit(h, k);
  // Setup: one person who is both an Administrator (can propose) and a Reviewer (could decide). Separation is by ACCOUNT, not by role.
  const pw = 'Tp!both-roles-test-password';
  h.secrets.passwords['admin-reviewer'] = pw;
  await h.owner(`insert into accounts (id, username, display_name, password_hash, roles) values ($1, 'admin-reviewer', 'Admin And Reviewer (synthetic)', $2, '{"Administrator","Reviewer"}') on conflict do nothing`, [BOTH, await hashPassword(pw)]);
});
afterAll(async () => {
  await g.resetBaseline();
  await g.removeTestAccounts();
  await h.close();
});
afterEach(async () => {
  at(0);
  await g.resetBaseline();
});

const uc = async () => (await h.owner<{ risk_tier: string; version: number; description: string }>('select risk_tier, version, description from use_cases where id = $1', [GOV.useCase]))[0]!;
const proposals = () => h.owner<{ id: string; status: string; base_revision: number; to_tier: string }>('select id, status, base_revision, to_tier from risk_tier_proposals order by created_at');
const statusOf = async (id: string) => (await proposals()).find((x) => x.id === id)!.status;
const decide = (who: string, id: string, decision: 'APPROVE' | 'REJECT', digest: string) => k.gov(who, `risk-tier-proposals/${id}/decision`, { decision, proposed_change_digest: digest });
async function makeCritical() {
  const r = await g.apply((d) => { d.use_cases[0].risk_tier = 'CRITICAL'; }, { reason: 'Raise to CRITICAL' }); // raising needs no review
  expect(r.status).toBe(200);
  expect((await uc()).risk_tier).toBe('CRITICAL');
}
async function propose(to = 'HIGH', who = 'demo-admin') {
  const r = await g.apply((d) => { d.use_cases[0].risk_tier = to; }, { reason: 'Lower after review', who });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  expect(r.json.applied).toBe(false);
  return { id: r.json.risk_tier_proposal_id as string, digest: r.json.proposed_change_digest as string, base: r.json.base_revision as number };
}

describe('a downgrade is only ever a proposal (R7.6, R7.7)', () => {
  it('config/apply creates the proposal and changes NOTHING: tier, version and configuration version are untouched, and the audit trail names the proposer and reason', async () => {
    await makeCritical();
    const before = { uc: await uc(), cfg: (await g.config()).config_version };
    const p = await propose();
    expect(await uc()).toEqual(before.uc);
    expect((await g.config()).config_version).toBe(before.cfg);
    expect((await proposals()).filter((x) => x.status === 'PENDING')).toHaveLength(1);
    expect(p.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(p.base).toBe(before.uc.version);
    const ev = (await h.owner<{ actor_id: string; payload_summary: any }>(`select actor_id, payload_summary from audit_events where action = 'RISK_TIER_PROPOSAL_CREATED' order by seq desc limit 1`))[0]!;
    expect(ev.actor_id).toBe(GOV.acct.admin);
    expect(ev.payload_summary).toMatchObject({ from_tier: 'CRITICAL', to_tier: 'HIGH', reason: 'Lower after review', proposed_change_digest: p.digest });
  });

  it('a mixed submission is rejected whole with an actionable message: no part of the downgrade, and none of the other changes, takes effect', async () => {
    await makeCritical();
    const before = await uc();
    const cfg0 = (await g.config()).config_version;
    const proposalsBefore = (await proposals()).length;
    const cases: [string, (d: any) => void][] = [
      ['downgrade plus another field of the same use case', (d) => { d.use_cases[0].risk_tier = 'MEDIUM'; d.use_cases[0].description = 'MUST NOT APPLY'; }],
      ['downgrade plus an unrelated entity', (d) => { d.use_cases[0].risk_tier = 'MEDIUM'; d.vendors[0].description = 'MUST NOT APPLY'; }],
      ['downgrade plus a policy version change', (d) => { d.use_cases[0].risk_tier = 'MEDIUM'; d.policy_version = 'mixed-1'; }],
    ];
    for (const [name, mutate] of cases) {
      const r = await g.apply(mutate);
      expect(r.status, name).toBe(409);
      expect(r.json.problems.map((p: any) => p.code), name).toContain('MIXED_DOWNGRADE_SUBMISSION');
      expect(r.json.problems.find((p: any) => p.code === 'MIXED_DOWNGRADE_SUBMISSION').message, name).toMatch(/by itself/);
    }
    expect(await uc()).toEqual(before);
    expect((await g.config()).config_version).toBe(cfg0);
    expect((await proposals()).length).toBe(proposalsBefore);
    expect((await h.owner<{ description: string }>('select description from vendors limit 1'))[0]!.description).not.toBe('MUST NOT APPLY');
  });

  it('only one proposal can wait per use case; a non-CRITICAL tier changes directly, and raising needs no review', async () => {
    await makeCritical();
    await propose();
    const again = await g.apply((d) => { d.use_cases[0].risk_tier = 'LOW'; });
    expect(again.status).toBe(409);
    expect(again.json.error).toBe('PROPOSAL_ALREADY_PENDING');
    await g.resetBaseline();
    const direct = await g.apply((d) => { d.use_cases[0].risk_tier = 'MEDIUM'; }); // from HIGH: not a CRITICAL downgrade, so no proposal
    expect(direct.status).toBe(200);
    expect(direct.json.applied).toBe(true);
    expect((await uc()).risk_tier).toBe('MEDIUM');
  });
});

describe('G-01: the Reviewer decision', () => {
  it('APPROVER_NOT_ELIGIBLE: the person who proposed it cannot approve it, even holding the Reviewer role; a different Reviewer can', async () => {
    await makeCritical();
    const p = await propose('HIGH', 'admin-reviewer');
    const self = await decide('admin-reviewer', p.id, 'APPROVE', p.digest);
    expect(self.status).toBe(403);
    expect(self.json.error).toBe('APPROVER_NOT_ELIGIBLE');
    expect((await uc()).risk_tier).toBe('CRITICAL');
    expect(await statusOf(p.id)).toBe('PENDING');
    // Role is required too: an Administrator without Reviewer, and a Business Owner, are refused.
    for (const who of ['demo-admin', 'demo-business-owner', 'demo-security-owner']) expect((await decide(who, p.id, 'APPROVE', p.digest)).status, who).toBe(403);
    const before = await uc();
    const ok = await decide('demo-reviewer', p.id, 'APPROVE', p.digest);
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ status: 'APPROVED_APPLIED', risk_tier: 'HIGH', use_case_version: before.version + 1 });
    expect((await uc()).risk_tier).toBe('HIGH');
    const ev = (await h.owner<{ actor_id: string; payload_summary: any }>(`select actor_id, payload_summary from audit_events where action = 'RISK_TIER_CHANGED' order by seq desc limit 1`))[0]!;
    expect(ev.actor_id).toBe('00000000-0000-4000-8000-0000000000a7');
    expect(ev.payload_summary).toMatchObject({ previous_tier: 'CRITICAL', new_tier: 'HIGH', proposed_by: BOTH, proposed_change_digest: p.digest });
    expect((await decide('demo-reviewer', p.id, 'APPROVE', p.digest)).json.error).toBe('PROPOSAL_NOT_PENDING'); // decided once
  });

  it('STALE: an owner change after the proposal moves the base revision; approval then fails, STALE is persisted, the tier stays CRITICAL', async () => {
    await makeCritical();
    const p = await propose();
    const legal = (await h.owner<{ id: string }>(`select id from accounts where username = 'demo-legal-owner'`))[0]!.id;
    await h.owner(`insert into accounts (id, username, display_name, password_hash, roles) values ('00000000-0000-4000-8000-0000000000b4', 'second-legal', 'Second Legal (synthetic)', 'x', '{"Legal Owner"}') on conflict do nothing`);
    const owners = await k.gov('demo-admin', 'owners', { use_case_id: GOV.useCase, reason: 'handover', assignments: [{ role: 'LEGAL_OWNER', account_id: '00000000-0000-4000-8000-0000000000b4' }] });
    expect(owners.status).toBe(200);
    await k.govern(`update use_case_owners set account_id = '${legal}' where use_case_id = '${GOV.useCase}' and role = 'LEGAL_OWNER'`);
    const r = await decide('demo-reviewer', p.id, 'APPROVE', p.digest);
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('PROPOSAL_STALE');
    expect((await uc()).risk_tier).toBe('CRITICAL');
    expect(await statusOf(p.id)).toBe('STALE');
    expect((await decide('demo-reviewer', p.id, 'APPROVE', p.digest)).json.error).toBe('PROPOSAL_STALE'); // stays stale
  });

  it('digest binding: a wrong or another proposal\'s digest is refused and changes nothing; a tampered stored record is detected', async () => {
    await makeCritical();
    const p = await propose();
    expect((await decide('demo-reviewer', p.id, 'APPROVE', 'f'.repeat(64))).json.error).toBe('PROPOSAL_DIGEST_MISMATCH');
    expect((await decide('demo-reviewer', p.id, 'REJECT', 'f'.repeat(64))).json.error).toBe('PROPOSAL_DIGEST_MISMATCH');
    expect((await uc()).risk_tier).toBe('CRITICAL');
    expect(await statusOf(p.id)).toBe('PENDING');
    expect((await k.gov('demo-reviewer', `risk-tier-proposals/${p.id}/decision`, { decision: 'APPROVE' })).status).toBe(400); // the digest echo is required
    // Tamper with the stored record directly in the database (guards bypassed, as an attacker with DB access would).
    await k.govern(`update risk_tier_proposals set proposed_record = jsonb_set(proposed_record, '{risk_tier}', '"LOW"') where id = '${p.id}'`);
    expect((await decide('demo-reviewer', p.id, 'APPROVE', p.digest)).json.error).toBe('PROPOSAL_TAMPERED');
    expect((await uc()).risk_tier).toBe('CRITICAL');
  });

  it('EXPIRED: the proposal is valid one millisecond before 24 hours and expired exactly at 24 hours, and EXPIRED is persisted', async () => {
    await makeCritical();
    at(0);
    const late = await propose();
    at(24 * 3_600_000);
    const r = await decide('demo-reviewer', late.id, 'APPROVE', late.digest);
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('PROPOSAL_EXPIRED');
    expect((await proposals()).find((x) => x.id === late.id)!.status).toBe('EXPIRED');
    expect((await uc()).risk_tier).toBe('CRITICAL');
    at(0);
    const early = await propose();
    at(24 * 3_600_000 - 1);
    expect((await decide('demo-reviewer', early.id, 'APPROVE', early.digest)).status).toBe(200);
    expect((await uc()).risk_tier).toBe('HIGH');
  });

  it('REJECT keeps the tier CRITICAL and records the decision; a reason is required to propose at all (R7.7)', async () => {
    await makeCritical();
    const p = await propose();
    const r = await decide('demo-reviewer', p.id, 'REJECT', p.digest);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: 'REJECTED', risk_tier: 'CRITICAL' });
    const cur = await g.config();
    const doc = structuredClone(cur.document);
    doc.use_cases[0].risk_tier = 'LOW';
    expect((await k.gov('demo-admin', 'config/apply', { base_config_version: cur.config_version, reason: '   ', document: doc })).status).toBe(400);
    expect((await h.owner<{ n: string }>('select count(*) n from risk_tier_proposals where status = $1', ['PENDING']))[0]!.n).toBe('0');
  });
});
