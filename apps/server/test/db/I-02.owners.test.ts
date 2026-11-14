import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { govKit } from './gov-kit';

// I-02 and the owner-removal rejection (task 14.2), through the real endpoint `POST /api/v1/governance/owners`.
let h: Harness;
let k: ReturnType<typeof refundKit>;
const NEW_BO = '00000000-0000-4000-8000-0000000000b1';
const NO_ROLE = '00000000-0000-4000-8000-0000000000b2';
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
  // Setup (not the behavior under test): two more human accounts, one holding the Business Owner role and one holding none.
  await h.owner(`insert into accounts (id, username, display_name, password_hash, roles) values
    ('${NEW_BO}', 'second-business-owner', 'Second Business Owner (synthetic)', 'x', '{"Business Owner"}'),
    ('${NO_ROLE}', 'no-role-user', 'No Role (synthetic)', 'x', '{}') on conflict do nothing`);
});
afterAll(async () => {
  await govKit(h, k).resetBaseline();
  await govKit(h, k).removeTestAccounts();
  await h.close();
});
afterEach(async () => {
  await k.govern(`update use_case_owners set account_id = '${GOV.acct.business}' where use_case_id = '${GOV.useCase}' and role = 'BUSINESS_OWNER';
    insert into use_case_owners (use_case_id, role, account_id) values ('${GOV.useCase}', 'DATA_OWNER', '${GOV.acct.data}') on conflict (use_case_id, role) do nothing;
    update use_cases set status = 'ACTIVE' where id = '${GOV.useCase}'`);
});
const owners = (body: Record<string, unknown>, who = 'demo-admin') => k.gov(who, 'owners', { use_case_id: GOV.useCase, reason: 'Role handover', ...body });
const ucRow = async () => (await h.owner<{ version: number; status: string }>('select version, status from use_cases where id = $1', [GOV.useCase]))[0]!;
const ownerOf = async (role: string) => (await h.owner<{ account_id: string }>('select account_id from use_case_owners where use_case_id = $1 and role = $2', [GOV.useCase, role]))[0]?.account_id;

describe('I-02: Business Owner reassigned while a task is pending (R12.22, R6.4)', () => {
  it('invalidates every pending task and unconsumed approval needing that role, denies each request APPROVAL_INVALIDATED, increments the version, and leaves an executed request alone', async () => {
    const pending = await k.submit();
    const approved = await k.authorized();
    const done = await k.authorized();
    expect((await k.execute(done.requestId, done.ref)).json.status).toBe('EXECUTED');
    const before = await ucRow();
    const r = await owners({ assignments: [{ role: 'BUSINESS_OWNER', account_id: NEW_BO }] });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ changed_roles: ['BUSINESS_OWNER'], use_case_version: before.version + 1 });
    expect(r.json.denied_requests).toBeGreaterThanOrEqual(2);
    expect(await ownerOf('BUSINESS_OWNER')).toBe(NEW_BO);
    expect((await k.taskOf(pending.requestId))).toMatchObject({ status: 'INVALIDATED' });
    expect(await k.requestOf(pending.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_INVALIDATED' });
    expect(await k.approvalOf(approved.requestId)).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'OWNER_CHANGE' });
    expect(await k.requestOf(approved.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_INVALIDATED' });
    expect((await k.requestOf(done.requestId))!.status).toBe('EXECUTED');
    expect((await k.approvalOf(done.requestId))!.status).toBe('CONSUMED');
    expect((await ucRow()).version).toBe(before.version + 1);
    // The former owner is no longer eligible to decide a NEW request; the new owner is.
    const fresh = await k.submit();
    expect((await k.decide(fresh.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: fresh.digest })).json.error).toBe('APPROVER_NOT_ELIGIBLE');
    // The audit trail records previous owner, new owner, role, acting user (R6.4).
    const ev = (await h.owner<{ actor_id: string; payload_summary: any }>(`select actor_id, payload_summary from audit_events where action = 'OWNER_REASSIGNED' order by seq desc limit 1`))[0]!;
    expect(ev.actor_id).toBe(GOV.acct.admin);
    expect(ev.payload_summary).toMatchObject({ role: 'BUSINESS_OWNER', previous_owner: GOV.acct.business, new_owner: NEW_BO, reason: 'Role handover' });
  });

  it('a change to another role does not touch a task that needs the Business Owner', async () => {
    const pending = await k.submit();
    const legal = (await h.owner<{ id: string }>(`select id from accounts where username = 'demo-legal-owner'`))[0]!.id;
    await k.govern(`update accounts set roles = roles || '{"Legal Owner"}' where id = '${NEW_BO}'`);
    const r = await owners({ assignments: [{ role: 'LEGAL_OWNER', account_id: NEW_BO }] });
    await k.govern(`update use_case_owners set account_id = '${legal}' where use_case_id = '${GOV.useCase}' and role = 'LEGAL_OWNER'; update accounts set roles = '{"Business Owner"}' where id = '${NEW_BO}'`);
    expect(r.status).toBe(200);
    expect((await k.taskOf(pending.requestId))!.status).toBe('PENDING');
    expect((await k.requestOf(pending.requestId))!.status).toBe('AWAITING_APPROVAL');
  });
});

describe('required owners and eligibility (R6.2, R6.3, R6.8)', () => {
  it('removing a required owner from an ACTIVE use case without a replacement is rejected, and nothing changes', async () => {
    const pending = await k.submit();
    const before = await ucRow();
    const auditBefore = Number((await h.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n);
    const r = await owners({ assignments: [{ role: 'DATA_OWNER', account_id: null }] });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ error: 'OWNER_REQUIRED', missing_roles: ['DATA_OWNER'] });
    expect(await ownerOf('DATA_OWNER')).toBe(GOV.acct.data);
    expect(await ucRow()).toEqual(before);
    expect((await k.taskOf(pending.requestId))!.status).toBe('PENDING');
    expect(Number((await h.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n)).toBe(auditBefore);
  });

  it('removal together with a non-ACTIVE status in the same operation is allowed, and closes the use case\'s open requests USE_CASE_NOT_ACTIVE', async () => {
    const pending = await k.submit();
    const r = await owners({ assignments: [{ role: 'DATA_OWNER', account_id: null }], new_status: 'DRAFT' });
    expect(r.status).toBe(200);
    expect(await ownerOf('DATA_OWNER')).toBeUndefined();
    expect((await ucRow()).status).toBe('DRAFT');
    expect(await k.requestOf(pending.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'USE_CASE_NOT_ACTIVE' });
    // Setting it ACTIVE again while an owner is unassigned is rejected, identifying each missing owner (R6.2) ...
    const again = await owners({ assignments: [{ role: 'BUSINESS_OWNER', account_id: GOV.acct.business }], new_status: 'ACTIVE' }).then((x) => x, () => null);
    expect(again!.status).toBe(409);
    expect(again!.json).toMatchObject({ error: 'OWNER_REQUIRED', missing_roles: ['DATA_OWNER'] });
    expect((await ucRow()).status).toBe('DRAFT');
    // ... and allowed once the replacement is part of the same operation.
    const ok = await owners({ assignments: [{ role: 'DATA_OWNER', account_id: GOV.acct.data }], new_status: 'ACTIVE' });
    expect(ok.status).toBe(200);
    expect((await ucRow()).status).toBe('ACTIVE');
  });

  it('rejects an owner who is not an individual holder of the matching role: an account without the role, an unknown id, and an agent id (R6.3)', async () => {
    for (const bad of [NO_ROLE, '00000000-0000-4000-8000-0000000000ee', '00000000-0000-4000-8000-0000000000d1']) {
      const r = await owners({ assignments: [{ role: 'BUSINESS_OWNER', account_id: bad }] });
      expect(r.status, bad).toBe(422);
      expect(r.json.error).toBe('OWNER_NOT_ELIGIBLE');
    }
    expect(await ownerOf('BUSINESS_OWNER')).toBe(GOV.acct.business);
  });

  it('refuses a no-op, a duplicated role, an unknown field and a missing reason; and only an Administrator may do it (and the refusal is recorded)', async () => {
    expect((await owners({ assignments: [{ role: 'BUSINESS_OWNER', account_id: GOV.acct.business }] })).json.error).toBe('NO_CHANGE');
    expect((await owners({ assignments: [{ role: 'BUSINESS_OWNER', account_id: NEW_BO }, { role: 'BUSINESS_OWNER', account_id: GOV.acct.business }] })).status).toBe(400);
    expect((await owners({ assignments: [{ role: 'BUSINESS_OWNER', account_id: NEW_BO }], extra: 1 })).status).toBe(400);
    expect((await owners({ assignments: [{ role: 'BUSINESS_OWNER', account_id: NEW_BO }], reason: ' ' })).status).toBe(400);
    for (const who of ['demo-business-owner', 'demo-security-owner', 'demo-reviewer', 'demo-requester']) {
      const r = await owners({ assignments: [{ role: 'BUSINESS_OWNER', account_id: NEW_BO }] }, who);
      expect(r.status, who).toBe(403);
    }
    expect(await ownerOf('BUSINESS_OWNER')).toBe(GOV.acct.business);
    expect(Number((await h.owner<{ n: string }>(`select count(*) n from audit_events where action = 'OWNER_CHANGE_REJECTED'`))[0]!.n)).toBeGreaterThanOrEqual(4);
  });

  it('one account may hold more than one owner role (R6.6)', async () => {
    await k.govern(`update accounts set roles = roles || '{"Security Owner"}' where id = '${NEW_BO}'`);
    const r = await owners({ assignments: [{ role: 'SECURITY_OWNER', account_id: NEW_BO }, { role: 'BUSINESS_OWNER', account_id: NEW_BO }] });
    await k.govern(`update use_case_owners set account_id = '${GOV.acct.security}' where use_case_id = '${GOV.useCase}' and role = 'SECURITY_OWNER'; update accounts set roles = '{"Business Owner"}' where id = '${NEW_BO}'`);
    expect(r.status).toBe(200);
    expect(r.json.changed_roles).toEqual(['SECURITY_OWNER', 'BUSINESS_OWNER']);
  });
});
