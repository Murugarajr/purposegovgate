import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createBarrierDb, type BarrierDb } from './barrier';
import { IDS, startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { PERM_REFUND, govKit } from './gov-kit';

// C-04 and the additional races of the S3 preflight (task 14.3), all through REAL endpoints with a test-only driver barrier. Each race is
// run in both orders: the governance mutation ordered first (the other transaction must see its result) and the other transaction
// ordered first (its effect and evidence must be untouched by the mutation that comes after it).
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
let bdb: BarrierDb;
beforeAll(async () => {
  h = await startHarness({}, {}, { makeDb: (url) => (bdb = createBarrierDb(url)).db });
  k = refundKit(h);
  g = govKit(h, k);
}, 120_000);
afterAll(async () => {
  await g.resetBaseline();
  await g.removeTestAccounts();
  await h.close();
});
afterEach(async () => {
  bdb.disarm();
  await g.resetBaseline();
});

const waitShared = () => k.waitForLockWait(/pg_advisory_xact_lock_shared/);
const waitExclusive = () => k.waitForLockWait(/pg_advisory_xact_lock\(/);
const newRule = () => g.apply((d) => d.policy_rules.push(g.newRule(`RULE-RACE-${Date.now()}`, { resource: IDS.refundTool, operation: 'FINANCIAL' })), { bumpPolicy: true, reason: 'race' });
const revoke = () => k.gov('demo-admin', 'permissions/revoke', { permission_id: PERM_REFUND, reason: 'race' });
const suspend = () => k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'race' });
const reassign = () => k.gov('demo-admin', 'owners', { use_case_id: GOV.useCase, reason: 'race', assignments: [{ role: 'BUSINESS_OWNER', account_id: '00000000-0000-4000-8000-0000000000b1' }] });

/** The mutation holds exclusive L1 at a barrier before its COMMIT; the other call starts, blocks on L1, then the mutation commits. */
async function mutationFirst<M, O>(mutation: () => Promise<M>, other: () => Promise<O>): Promise<[M, O]> {
  const armed = bdb.arm({ kind: 'exclusive', before: 'commit' });
  const m = mutation();
  await armed.waitReached();
  const o = other();
  expect(await waitShared(), 'the other transaction must be waiting for L1').toBe(true);
  armed.release();
  return Promise.all([m, o]);
}
/** The other transaction holds shared L1 at a barrier just before its COMMIT; the mutation blocks on L1, then the other commits first. */
async function otherFirst<M, O>(mutation: () => Promise<M>, other: () => Promise<O>, when: RegExp): Promise<[M, O]> {
  const armed = bdb.arm({ kind: 'shared', before: 'commit', when });
  const o = other();
  await armed.waitReached();
  const m = mutation();
  expect(await waitExclusive(), 'the mutation must be waiting for L1').toBe(true);
  armed.release();
  return Promise.all([m, o]);
}

describe.each([
  ['a policy rule change', newRule, 'APPROVAL_POLICY_CHANGED'],
  ['a Permission revoke', revoke, 'APPROVAL_POLICY_CHANGED'],
  ['an agent suspension', suspend, 'AGENT_NOT_ACTIVE'],
] as const)('C-04: %s racing an execute', (_name, mutation, code) => {
  it('mutation ordered first: the execute reads the mutated state (DENIED, approval INVALIDATED, no fixture row)', async () => {
    const a = await k.authorized();
    const [m, e] = await mutationFirst(mutation, () => k.execute(a.requestId, a.ref));
    expect(m.status).toBe(200);
    expect(e.json).toMatchObject({ status: 'DENIED', primary_reason_code: code });
    expect((await k.approvalOf(a.requestId))!.status).toBe('INVALIDATED');
    expect(await k.refundRows(a.requestId)).toBe(0);
  });
  it('execute ordered first: it completes with its effect and evidence, and the later mutation does not alter them (R27.16)', async () => {
    const a = await k.authorized();
    const open = await k.submit();
    const [m, e] = await otherFirst(mutation, () => k.execute(a.requestId, a.ref), /refund_requests_demo/);
    expect(e.json).toMatchObject({ status: 'EXECUTED', replay: false });
    expect(m.status).toBe(200);
    expect((await k.requestOf(a.requestId))!.status).toBe('EXECUTED');
    expect((await k.approvalOf(a.requestId))!.status).toBe('CONSUMED');
    expect(await k.refundRows(a.requestId)).toBe(1);
    expect((await k.requestOf(open.requestId))!.status).toBe('DENIED'); // it affects only the open requests
  });
});

describe('an approval decision racing a governance mutation', () => {
  it.each([
    ['a policy rule change', newRule, 'APPROVAL_POLICY_CHANGED'],
    ['an owner reassignment', reassign, 'APPROVAL_INVALIDATED'],
    ['an agent suspension', suspend, 'AGENT_NOT_ACTIVE'],
  ] as const)('%s ordered first: the decision finds the task INVALIDATED and records nothing', async (_name, mutation, code) => {
    await h.owner(`insert into accounts (id, username, display_name, password_hash, roles) values ('00000000-0000-4000-8000-0000000000b1', 'second-business-owner', 'Second Business Owner (synthetic)', 'x', '{"Business Owner"}') on conflict do nothing`);
    const s = await k.submit();
    const [m, d] = await mutationFirst(mutation, () => k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest }));
    expect(m.status).toBe(200);
    expect(d.status).toBe(409);
    expect(d.json.error).toBe('APPROVAL_INVALIDATED');
    expect(await k.approvalOf(s.requestId)).toBeUndefined();
    expect((await k.requestOf(s.requestId))).toMatchObject({ status: 'DENIED', primary_reason_code: code });
  });
  it.each([
    ['a policy rule change', newRule, 'APPROVAL_POLICY_CHANGED'],
    ['an owner reassignment', reassign, 'APPROVAL_INVALIDATED'],
    ['an agent suspension', suspend, 'AGENT_NOT_ACTIVE'],
  ] as const)('the decision ordered first, then %s: the approval is recorded and then invalidated, never left usable', async (_name, mutation, code) => {
    await h.owner(`insert into accounts (id, username, display_name, password_hash, roles) values ('00000000-0000-4000-8000-0000000000b1', 'second-business-owner', 'Second Business Owner (synthetic)', 'x', '{"Business Owner"}') on conflict do nothing`);
    const s = await k.submit();
    const [m, d] = await otherFirst(mutation, () => k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest }), /into "approvals"/);
    expect(d.status).toBe(200);
    expect(m.status).toBe(200);
    expect(await k.approvalOf(s.requestId)).toMatchObject({ status: 'INVALIDATED' });
    expect(await k.requestOf(s.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: code });
    const e = await k.execute(s.requestId, s.ref);
    expect(e.json.status).toBe('DENIED');
    expect(await k.refundRows(s.requestId)).toBe(0);
  });
});

describe('two governance mutations serialize on L1', () => {
  it('a second mutation waits for the first, then sees its result: the stale one is refused and the configuration version moves by exactly one', async () => {
    const cur = await g.config();
    const submit = (text: string) => { const d = structuredClone(cur.document); d.vendors[0].description = text; return k.gov('demo-admin', 'config/apply', { base_config_version: cur.config_version, reason: text, document: d }); };
    const armed = bdb.arm({ kind: 'exclusive', before: 'commit' });
    const first = submit('first');
    await armed.waitReached();
    const second = submit('second');
    expect(await waitExclusive(), 'the second mutation must be waiting for L1').toBe(true);
    armed.release();
    const [a, b] = await Promise.all([first, second]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(409);
    expect(b.json.error).toBe('CONFIG_BASE_STALE');
    expect((await g.config()).config_version).toBe(cur.config_version + 1);
    expect((await h.owner<{ description: string }>('select description from vendors order by id limit 1'))[0]!.description).toBe('first');
  });
});
