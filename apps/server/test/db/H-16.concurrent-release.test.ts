import { evaluate as realEvaluate } from '@pgg/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createBarrierDb, type BarrierDb } from './barrier';
import { govKit } from './gov-kit';
import { IDS, startHarness, type Harness } from './harness';
import { hostedKit } from './hosted-kit';
import { DRAFT_TEXT, gate, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { refundKit } from './refund-kit';
// H-16 (approved at the S4 preflight): concurrent FIRST release. "First release" is the status itself: the attempt that wins the request row lock and
// performs the guarded RESULT_RECORDED -> EXECUTED / OUTPUT_WITHHELD transition is the first. Every other concurrent attempt waits on that lock and
// then sees the committed status, so it takes the later-release path. Each attempt keeps its own Re-evaluation Record and audit event.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
let hk: ReturnType<typeof hostedKit>;
let model: ScriptedProvider;
let bdb: BarrierDb;
const failEval = { count: 0 };
const evaluateSeam: typeof realEvaluate = (...a) => {
  if (failEval.count > 0) {
    failEval.count -= 1;
    throw new Error('policy engine exploded (test injection)');
  }
  return realEvaluate(...a);
};
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model, evaluate: evaluateSeam }, {}, { makeDb: (url) => (bdb = createBarrierDb(url)).db });
  k = refundKit(h);
  g = govKit(h, k);
  hk = hostedKit(h, k);
}, 120_000);
afterAll(async () => { bdb.disarm(); await g.resetBaseline(); await h.close(); });
afterEach(async () => {
  bdb.disarm();
  failEval.count = 0;
  await g.resetBaseline();
  for (const s of await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null')) await k.gov('demo-admin', `suspensions/${s.suspension_id}/resume`, { reason: 'test cleanup' });
});
/** A hosted draft whose own first release did not complete (a policy-engine exception was armed while the provider call was held). */
async function pendingDraft() {
  const hold = gate();
  model.script.push({ holdUntil: hold.promise });
  const n = model.calls;
  const call = hk.draft();
  await model.reached(n + 1);
  failEval.count = 1;
  hold.open();
  const d = await call;
  failEval.count = 0;
  expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED');
  return d;
}
const waitRowLock = () => k.waitForLockWait(/action_requests.*for update/i);
const waitShared = () => k.waitForLockWait(/pg_advisory_xact_lock_shared/);
const waitExclusive = () => k.waitForLockWait(/pg_advisory_xact_lock\(/);
const firstFlags = async (id: string) => (await hk.releases(id)).map((r) => r.payload_summary.first_release);

describe('H-16: two concurrent first releases', () => {
  it('serialize on the request row: both return the SAME bytes, exactly one performs the status transition, and each has its own Re-evaluation Record and audit event', async () => {
    const d = await pendingDraft();
    const calls = model.calls;
    const armed = bdb.arm({ kind: 'shared', before: 'commit', when: /from "model_outputs"/ });
    const a = hk.gwRelease(d.requestId, d.ref);
    await armed.waitReached(); // A holds the row lock just before its COMMIT
    const b = hk.gwRelease(d.requestId, await h.ref());
    expect(await waitRowLock(), 'B must be waiting for the request row').toBe(true);
    expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED'); // nothing is visible before A commits
    armed.release();
    const [ra, rb] = await Promise.all([a, b]);
    for (const r of [ra, rb]) expect(r.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
    expect(ra.json.output).toEqual(rb.json.output);
    expect(ra.json.output.text).toBe(DRAFT_TEXT);
    expect(await firstFlags(d.requestId)).toEqual([true, false]); // one first release, in commit order
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'HOSTED_RELEASED'`, [d.requestId])).toBe(1);
    expect((await hk.reevals(d.requestId)).filter((x) => x.decision === 'ALLOW')).toHaveLength(2);
    expect(new Set((await hk.releases(d.requestId)).map((r) => r.payload_summary.release_attempt_id)).size).toBe(2);
    expect(model.calls).toBe(calls);
  });
  it('a failure of the first attempt (policy-engine exception) rolls it back whole, and the waiting attempt becomes the first release', async () => {
    const d = await pendingDraft();
    const held = await k.holdRequestRow(d.requestId);
    failEval.count = 1; // consumed by whichever attempt acquires the row first
    const a = hk.gwRelease(d.requestId, d.ref);
    const b = hk.gwRelease(d.requestId, await h.ref());
    expect(await waitRowLock()).toBe(true);
    await held.release();
    const rs = await Promise.all([a, b]);
    const failed = rs.filter((r) => r.status === 503);
    const ok = rs.filter((r) => r.status === 200);
    expect(failed).toHaveLength(1);
    expect(failed[0]!.json.error).toBe('POLICY_EVALUATION_FAILED');
    expect(failed[0]!.text).not.toContain(DRAFT_TEXT);
    expect(ok).toHaveLength(1);
    expect(ok[0]!.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
    expect(await firstFlags(d.requestId)).toEqual([true]); // the failed attempt left no event: the survivor is the first release
    expect((await hk.request(d.requestId)).status).toBe('EXECUTED');
  });
  it('an audit failure fails BOTH attempts whole (no status change, no event, no output), and once audit works the first release succeeds', async () => {
    const d = await pendingDraft();
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let rs;
    try {
      rs = await Promise.all([hk.gwRelease(d.requestId, d.ref), hk.gwRelease(d.requestId, await h.ref())]);
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    for (const r of rs) {
      expect(r.status).toBe(503);
      expect(r.json.error).toBe('AUDIT_WRITE_FAILED');
      expect(r.text).not.toContain(DRAFT_TEXT);
    }
    expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED');
    expect(await hk.releases(d.requestId)).toHaveLength(0);
    expect((await hk.reevals(d.requestId))).toHaveLength(0);
    expect((await hk.gwRelease(d.requestId, await h.ref())).json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
    expect(await firstFlags(d.requestId)).toEqual([true]);
  });
});

describe('H-16: a first release racing a denial', () => {
  it('suspension first: the release waits for L1, sees the suspension, and the FIRST release is permanently OUTPUT_WITHHELD', async () => {
    const d = await pendingDraft();
    const armed = bdb.arm({ kind: 'exclusive', before: 'commit' });
    const susp = k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'H-16' });
    await armed.waitReached();
    const rel = hk.gwRelease(d.requestId, d.ref);
    expect(await waitShared(), 'the release must be waiting for L1').toBe(true);
    armed.release();
    const [s, r] = await Promise.all([susp, rel]);
    expect(s.status).toBe(200);
    expect(r.json).toMatchObject({ status: 'OUTPUT_WITHHELD', release: 'WITHHELD', primary_reason_code: 'AGENT_NOT_ACTIVE' });
    expect(r.json.output).toBeUndefined();
    expect(await firstFlags(d.requestId)).toEqual([true]);
  });
  it('release first: the suspension waits, the first release commits EXECUTED with the output, and a LATER retrieval is withheld for that attempt only', async () => {
    const d = await pendingDraft();
    const armed = bdb.arm({ kind: 'shared', before: 'commit', when: /from "model_outputs"/ });
    const rel = hk.gwRelease(d.requestId, d.ref);
    await armed.waitReached();
    const susp = k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'H-16 b' });
    expect(await waitExclusive(), 'the suspension must be waiting for L1').toBe(true);
    armed.release();
    const [r, s] = await Promise.all([rel, susp]);
    expect(s.status).toBe(200);
    expect(r.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
    expect(r.json.output.text).toBe(DRAFT_TEXT);
    const later = await hk.gwRelease(d.requestId, await h.ref());
    expect(later.json).toMatchObject({ status: 'EXECUTED', release: 'WITHHELD', primary_reason_code: 'AGENT_NOT_ACTIVE' });
    expect(later.json.output).toBeUndefined();
    expect(await firstFlags(d.requestId)).toEqual([true, false]);
  });
});
