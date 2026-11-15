import { randomUUID } from 'node:crypto';
import { DEFAULT_MONITORING_CONFIG } from '@pgg/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFaultDb, createStatementHold } from './faults';
import { IDS, startHarness, type Harness } from './harness';
import { govKit } from './gov-kit';
import { hostedKit } from './hosted-kit';
import { scriptedProvider, type ScriptedProvider } from './model-fakes';
import { monitorKit } from './monitor-kit';
import { refundKit } from './refund-kit';
import { scanOnce } from '../../src/monitor/worker';
// M-05 (S5 repair, D3): one durable invocation-start fact per authorized execution attempt, priced in the SAME transaction as the start record. A start that cannot be recorded means the
// attempt does not run. A retry after a transient failure is a separate attempt. A replay, a status read, an approval wait, a terminal row or a repeated scan creates no start.
// These tests use the real gateway and routes. Where an interleaving must be exact, a TEST-ONLY hold pauses one statement of one transaction (see faults.ts).
let h: Harness;
let k: ReturnType<typeof refundKit>;
let hk: ReturnType<typeof hostedKit>;
let mk: ReturnType<typeof monitorKit>;
let g: ReturnType<typeof govKit>;
let model: ScriptedProvider;
const hold = createStatementHold();
/** Matches the shared governance lock that every execution-path transaction takes first. The edit takes the EXCLUSIVE lock, which this does not match. */
const sharedLock = { test: (s: string) => /pg_advisory_xact_lock_shared/.test(s) } as RegExp;
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model }, {}, { makeDb: (url) => createFaultDb(url, { kind: 'holdStatement', when: sharedLock, hold }, { max: 12 }) });
  k = refundKit(h);
  hk = hostedKit(h, k);
  mk = monitorKit(h, k);
  g = govKit(h, k);
});
afterAll(async () => {
  hold.release();
  await mk.resetMonitor();
  await g.resetBaseline();
  await h.close();
});
beforeEach(async () => {
  await mk.resetMonitor();
});
const scan = () => scanOnce({ db: h.db });
const factsOf = async (requestId: string) => (await mk.usageFacts()).filter((f) => f.request_id === requestId);
const editCosts = (base: number, costs: { model_invocation: number; tool_invocation: number }) =>
  k.api('demo-admin', 'POST', '/api/v1/monitoring/config', { reason: 'price boundary test', config: { base_version: base, value: { ...DEFAULT_MONITORING_CONFIG, costs } } });
/** When the attempt BEGAN, as the system recorded it: the start record when one exists, otherwise the attempt row. */
async function beganAt(requestId: string): Promise<Date> {
  const has = (await h.owner<{ r: string | null }>(`select to_regclass('pgg.usage_starts')::text as r`))[0]!.r;
  const rows = has
    ? await h.owner<{ t: Date }>(`select min(started_at) as t from pgg.usage_starts where request_id = $1`, [requestId])
    : await h.owner<{ t: Date }>(`select min(created_at) as t from pgg.execution_attempts where request_id = $1`, [requestId]);
  return new Date(rows[0]!.t);
}
const editCreatedAt = async (version: number) => new Date((await h.owner<{ t: Date }>(`select created_at as t from pgg.monitoring_config_versions where version = $1`, [version]))[0]!.t);

// These three were written FIRST, against the S5 tree before the repair, and failed for the reasons they name (retained log: .local/logs/s5r-red.txt). They pass only with migration 0009.
describe('what the attempt-based facts could not do: a lost T_close, and the price boundary of a configuration edit', () => {
  it('T_close cannot be written: the attempt that began still leaves ONE invocation-start fact, and the retry that then succeeds is a second', async () => {
    const a = await k.authorized();
    await k.govern(`update agents set status = 'SUSPENDED' where id = '${IDS.agent}'`);
    await h.owner('REVOKE INSERT ON execution_attempts FROM pgg_app'); // T_close records the ROLLED_BACK attempt, so this makes it fail (the C-01 technique)
    let first;
    try {
      first = await k.execute(a.requestId, a.ref);
    } finally {
      await h.owner('GRANT INSERT ON execution_attempts TO pgg_app');
      await k.govern(`update agents set status = 'ACTIVE' where id = '${IDS.agent}'`);
    }
    expect(first.status).toBe(503);
    expect(first.json.error).toBe('close_not_recorded');
    await scan();
    expect(await factsOf(a.requestId), 'the attempt began (it reached revalidation) and must be counted once').toHaveLength(1);
    const second = await k.execute(a.requestId, a.ref);
    expect(second.json.status).toBe('EXECUTED');
    await scan();
    expect(await factsOf(a.requestId), 'a retry is a separate execution attempt').toHaveLength(2);
  });
  it('a configuration edit that commits between a local attempt\'s BEGIN and its first lock: the attempt is priced under the version that was committed when it took the lock', async () => {
    const a = await k.authorized();
    hold.arm();
    const exec = k.execute(a.requestId, a.ref); // not awaited: its transaction has begun and is paused before its first lock
    await hold.engaged;
    const edit = await editCosts(1, { model_invocation: 1, tool_invocation: 3 });
    expect(edit.status, edit.text).toBe(200);
    hold.release();
    expect((await exec).json.status).toBe('EXECUTED');
    await scan();
    expect((await beganAt(a.requestId)).getTime(), 'precondition: the attempt began BEFORE the edit began').toBeLessThan((await editCreatedAt(2)).getTime());
    expect(await factsOf(a.requestId)).toEqual([expect.objectContaining({ kind: 'TOOL', units: '3.0000', config_version: 2 })]);
  });
  it('the same boundary for a hosted reservation: priced under the version committed when the reservation took the lock', async () => {
    const ref = await h.ref();
    hold.arm();
    const pending = hk.draft({ ref });
    await hold.engaged;
    const edit = await editCosts(1, { model_invocation: 2.5, tool_invocation: 1 });
    expect(edit.status, edit.text).toBe(200);
    hold.release();
    const d = await pending;
    expect(d.res.json.status, d.res.text).toBe('EXECUTED');
    await scan();
    expect((await beganAt(d.requestId)).getTime(), 'precondition: the reservation began BEFORE the edit began').toBeLessThan((await editCreatedAt(2)).getTime());
    expect(await factsOf(d.requestId)).toEqual([expect.objectContaining({ kind: 'MODEL', units: '2.5000', config_version: 2 })]);
  });
});

const startsOf = (requestId: string) =>
  h.owner<{ start_id: string; kind: string; units: string; config_version: number; started_at: Date }>(
    `select start_id, kind, units::text as units, config_version, started_at from pgg.usage_starts where request_id = $1 order by started_at, start_id`, [requestId]);
const attemptsOf = (requestId: string) =>
  h.owner<{ attempt_id: string; outcome: string; start_id: string | null }>(`select attempt_id, outcome, start_id from pgg.execution_attempts where request_id = $1 order by created_at, attempt_id`, [requestId]);

describe('one durable start per authorized attempt (D3), carried through the commit point and T_close', () => {
  it('a successful local attempt: one start (TOOL, priced, version 1); the COMMITTED row is the SAME attempt and references that start; scanning again changes nothing', async () => {
    const a = await k.authorized();
    expect((await k.execute(a.requestId, a.ref)).json.status).toBe('EXECUTED');
    const [start] = await startsOf(a.requestId);
    expect(start).toMatchObject({ kind: 'TOOL', units: '1.0000', config_version: 1 });
    expect(await attemptsOf(a.requestId)).toEqual([{ attempt_id: start!.start_id, outcome: 'COMMITTED', start_id: start!.start_id }]);
    await scan();
    await scan();
    await scan();
    expect(await factsOf(a.requestId)).toEqual([expect.objectContaining({ fact_id: start!.start_id, kind: 'TOOL', units: '1.0000', config_version: 1 })]); // the terminal row is NOT a second fact
  });
  it('a rolled-back attempt (revalidation failed, T_close wrote the row): one start, the ROLLED_BACK row references it, one fact', async () => {
    const a = await k.authorized();
    await k.govern(`update permissions set status = 'REVOKED' where id = '00000000-0000-4000-8000-000000000203'`);
    try {
      expect((await k.execute(a.requestId, a.ref)).json).toMatchObject({ decision: 'DENY', status: 'DENIED' });
    } finally {
      await k.govern(`update permissions set status = 'ACTIVE' where id = '00000000-0000-4000-8000-000000000203'`);
    }
    const [start] = await startsOf(a.requestId);
    expect(await attemptsOf(a.requestId)).toEqual([{ attempt_id: start!.start_id, outcome: 'ROLLED_BACK', start_id: start!.start_id }]);
    await scan();
    await scan();
    expect(await factsOf(a.requestId)).toHaveLength(1);
  });
  it('a retry after a transient commit-point failure is a SEPARATE attempt with its own start; only the attempt that committed has a terminal row', async () => {
    const f = await startHarness({}, {}, { makeDb: (url) => createFaultDb(url, { kind: 'failStatement', when: /insert into refund_requests_demo/i, code: '40001' }, { max: 10 }) });
    try {
      const fk = refundKit(f);
      const a = await fk.authorized();
      const first = await fk.execute(a.requestId, a.ref);
      expect(first.status).toBe(503);
      expect(first.json.error).toBe('transient_failure');
      expect((await fk.requestOf(a.requestId))!.status).toBe('AUTHORIZED');
      expect(await startsOf(a.requestId), 'the first attempt began (T_start committed) even though its commit point rolled back').toHaveLength(1);
      expect((await fk.execute(a.requestId, a.ref)).json.status).toBe('EXECUTED');
      const starts = await startsOf(a.requestId);
      expect(starts).toHaveLength(2);
      expect(new Set(starts.map((s) => s.start_id)).size).toBe(2);
      const attempts = await attemptsOf(a.requestId);
      expect(attempts).toHaveLength(1);
      expect(attempts[0]).toMatchObject({ outcome: 'COMMITTED', start_id: starts[1]!.start_id, attempt_id: starts[1]!.start_id });
      await scan();
      await scan();
      expect(await factsOf(a.requestId), 'two attempts, two invocation starts, however often the monitor scans').toHaveLength(2);
    } finally {
      await f.close();
    }
  });
  it('T_close cannot be written: each attempt is one start, none has a terminal row, and the retry that commits is the second', async () => {
    const a = await k.authorized();
    await k.govern(`update agents set status = 'SUSPENDED' where id = '${IDS.agent}'`);
    await h.owner('REVOKE INSERT ON execution_attempts FROM pgg_app');
    try {
      expect((await k.execute(a.requestId, a.ref)).json.error).toBe('close_not_recorded');
      expect((await k.execute(a.requestId, a.ref)).json.error).toBe('close_not_recorded');
    } finally {
      await h.owner('GRANT INSERT ON execution_attempts TO pgg_app');
      await k.govern(`update agents set status = 'ACTIVE' where id = '${IDS.agent}'`);
    }
    expect(await attemptsOf(a.requestId)).toEqual([]);
    expect(await startsOf(a.requestId)).toHaveLength(2);
    expect((await k.execute(a.requestId, a.ref)).json.status).toBe('EXECUTED');
    await scan();
    await scan();
    expect(await factsOf(a.requestId)).toHaveLength(3);
  });
});

describe('what is NOT an invocation start', () => {
  it('an approval wait, a status read, a replay of an executed request, a request that was denied, and a repeated scan create no start', async () => {
    const waiting = await k.submit();
    expect((await k.execute(waiting.requestId, waiting.ref)).json.status).toBe('AWAITING_APPROVAL'); // an approval wait
    expect((await k.lookup('id', waiting.requestId, waiting.ref)).status).toBe(200);
    expect(await startsOf(waiting.requestId)).toHaveLength(0);
    const done = await k.authorized();
    expect((await k.execute(done.requestId, done.ref)).json.status).toBe('EXECUTED');
    expect((await startsOf(done.requestId))).toHaveLength(1);
    expect((await k.execute(done.requestId, done.ref)).status).toBe(200); // a replay: the receipt state, no second effect
    expect((await k.lookup('id', done.requestId, done.ref)).status).toBe(200); // a status read
    expect((await k.lookup('key', done.key, done.ref)).status).toBe(200);
    const again = await h.post(k.refundBody({ idempotency_key: done.key }), { ref: done.ref }); // a matching retry
    expect(again.status).toBeLessThan(500);
    expect(await startsOf(done.requestId)).toHaveLength(1);
    expect(await attemptsOf(done.requestId)).toHaveLength(1);
    const denied = await mk.denied('HR');
    expect((await k.execute(denied.requestId, await h.ref())).status).toBeLessThan(500); // a denied request is status only (another requester's ref may be refused: still no start)
    expect(await startsOf(denied.requestId)).toHaveLength(0);
    await scan();
    await scan();
    await scan();
    expect((await factsOf(done.requestId))).toHaveLength(1);
    expect((await factsOf(waiting.requestId))).toHaveLength(0);
  });
  it('a read-only intake request starts nothing', async () => {
    const read = await h.post(h.body({ idempotency_key: randomUUID().replaceAll('-', '') }), { ref: await h.ref() });
    expect(read.json.status).toBe('EXECUTED');
    expect(await startsOf(read.json.request_id)).toHaveLength(0);
    await scan();
    expect(await factsOf(read.json.request_id)).toHaveLength(0);
  });
});

describe('fail closed: a start that cannot be durably recorded and priced means the attempt does not run, and nothing is counted', () => {
  it('the start cannot be written: 503 start_not_recorded, the request stays AUTHORIZED, no effect, no attempt row, no start, no fact; the retry runs normally', async () => {
    const a = await k.authorized();
    await h.owner('REVOKE INSERT ON usage_starts FROM pgg_app');
    let res;
    try {
      res = await k.execute(a.requestId, a.ref);
    } finally {
      await h.owner('GRANT INSERT ON usage_starts TO pgg_app');
    }
    expect(res.status).toBe(503);
    expect(res.json.error).toBe('start_not_recorded');
    expect((await k.requestOf(a.requestId))!.status).toBe('AUTHORIZED');
    expect((await k.approvalOf(a.requestId))!.status).toBe('APPROVED');
    expect(await k.refundRows(a.requestId)).toBe(0);
    expect(await attemptsOf(a.requestId)).toEqual([]);
    expect(await startsOf(a.requestId)).toEqual([]);
    await scan();
    expect(await factsOf(a.requestId)).toEqual([]);
    expect((await k.execute(a.requestId, a.ref)).json.status).toBe('EXECUTED');
    expect(await k.refundRows(a.requestId)).toBe(1);
  });
  it('the monitoring configuration cannot be read (it no longer validates): the attempt is not started, and nothing is run or counted', async () => {
    const a = await k.authorized();
    await mk.ownerTx(`insert into monitoring_config_versions (version, config, created_by, reason) values (2, '{"checks":{}}'::jsonb, 'test', 'corrupt')`);
    let res;
    try {
      res = await k.execute(a.requestId, a.ref);
    } finally {
      await mk.ownerTx(`delete from monitoring_config_versions where version = 2`);
    }
    expect(res.status).toBe(503);
    expect(res.json.error).toBe('start_not_recorded');
    expect((await k.requestOf(a.requestId))!.status).toBe('AUTHORIZED');
    expect(await k.refundRows(a.requestId)).toBe(0);
    expect(await startsOf(a.requestId)).toEqual([]);
  });
  it('the commit transaction itself refuses a local attempt that has no start: a request that became AUTHORIZED after T_start looked is asked to retry, and nothing runs', async () => {
    const s = await k.submit(); // AWAITING_APPROVAL: T_start records nothing for it
    hold.arm(1); // let T_start through, hold the commit transaction before its first lock
    const pending = k.execute(s.requestId, s.ref);
    await hold.engaged;
    expect((await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).status).toBe(200); // now AUTHORIZED, with no start
    hold.release();
    const res = await pending;
    expect(res.status).toBe(503);
    expect(res.json.error).toBe('start_not_recorded');
    expect((await k.requestOf(s.requestId))!.status).toBe('AUTHORIZED');
    expect(await k.refundRows(s.requestId)).toBe(0);
    expect(await attemptsOf(s.requestId)).toEqual([]);
    expect(await startsOf(s.requestId)).toEqual([]);
    expect((await k.execute(s.requestId, s.ref)).json.status).toBe('EXECUTED'); // the retry is a new attempt with its own start
    expect(await startsOf(s.requestId)).toHaveLength(1);
  });
});

describe('hosted: the start and its price are written in the reservation transaction, beside the DISPATCHED row', () => {
  it('one MODEL start references the DISPATCHED row; the terminal outcome row is not a second fact; scanning again changes nothing', async () => {
    const d = await hk.draft();
    expect(d.res.json.status, d.res.text).toBe('EXECUTED');
    const [start] = await startsOf(d.requestId);
    expect(start).toMatchObject({ kind: 'MODEL', units: '1.0000', config_version: 1 });
    const attempts = await attemptsOf(d.requestId);
    expect(attempts.map((x) => x.outcome).sort()).toEqual(['DISPATCHED', 'SUCCEEDED']);
    expect(attempts.find((x) => x.outcome === 'DISPATCHED')).toMatchObject({ attempt_id: start!.start_id, start_id: start!.start_id });
    expect(attempts.find((x) => x.outcome === 'SUCCEEDED')!.start_id).toBeNull(); // a terminal hosted outcome is not an invocation start
    await scan();
    await scan();
    expect(await factsOf(d.requestId)).toEqual([expect.objectContaining({ fact_id: start!.start_id, kind: 'MODEL', units: '1.0000' })]);
  });
  it('an unreadable monitoring configuration stops the reservation: no dispatch row, no provider call, no start', async () => {
    const ref = await h.ref();
    const calls = model.calls;
    await mk.ownerTx(`insert into monitoring_config_versions (version, config, created_by, reason) values (2, '{"checks":{}}'::jsonb, 'test', 'corrupt')`);
    let d;
    try {
      d = await hk.draft({ ref });
    } finally {
      await mk.ownerTx(`delete from monitoring_config_versions where version = 2`);
    }
    expect(model.calls, 'the provider was not called').toBe(calls);
    expect(d.res.status).toBeGreaterThanOrEqual(500);
    if (d.requestId) expect(await startsOf(d.requestId)).toEqual([]);
  });
});

describe('monitor compatibility: attempt rows without a start are still counted, once, and a row that has a start is never counted twice', () => {
  it('a fixture attempt row (no start) and a real attempt (with a start) on one request make two facts, however often the monitor scans', async () => {
    const a = await k.authorized();
    expect((await k.execute(a.requestId, a.ref)).json.status).toBe('EXECUTED');
    const legacy = await mk.localAttempt(a.requestId, new Date(Date.now() - 1000));
    await scan();
    await scan();
    const facts = await factsOf(a.requestId);
    expect(facts).toHaveLength(2);
    expect(facts.map((f) => f.fact_id)).toContain(legacy);
    expect((await attemptsOf(a.requestId)).filter((x) => x.attempt_id === legacy)[0]!.start_id).toBeNull();
  });
});

describe('counting rules pinned by the reviewer: what is and is not a fact', () => {
  const needApproval = (rule: string) => g.apply((d) => d.policy_rules.push(g.newRule(rule, { resource: IDS.draftTool }, { effect: 'REQUIRE_APPROVAL', approver_role: 'BUSINESS_OWNER' })), { bumpPolicy: true });
  it('a HOSTED request that fails revalidation at execute (no reservation, no provider call) produces NO usage fact: its LOCAL ROLLED_BACK row is neither a model nor a tool invocation', async () => {
    expect((await needApproval('RULE-M05-DRAFT')).status).toBe(200);
    try {
      const a = await hk.approvedDraft(); // AUTHORIZED, not yet reserved
      const calls = model.calls;
      await k.govern(`update agents set status = 'SUSPENDED' where id = '${IDS.agent}'`);
      let res;
      try {
        res = await k.execute(a.requestId, a.ref);
      } finally {
        await k.govern(`update agents set status = 'ACTIVE' where id = '${IDS.agent}'`);
      }
      expect(res.json).toMatchObject({ status: 'DENIED', primary_reason_code: 'AGENT_NOT_ACTIVE' });
      expect(model.calls, 'no provider call').toBe(calls);
      // The row exists (T_close writes it for every request that fails revalidation), has no start, and is exactly what must not be counted.
      expect(await attemptsOf(a.requestId)).toEqual([{ attempt_id: expect.any(String), outcome: 'ROLLED_BACK', start_id: null }]);
      expect(await startsOf(a.requestId)).toEqual([]);
      await scan();
      await scan();
      expect(await factsOf(a.requestId)).toEqual([]);
    } finally {
      await g.resetBaseline();
    }
  });
  it('a committed hosted reservation is exactly one fact, including when the outcome is later unknown', async () => {
    model.script.push({ outcome: { kind: 'UNKNOWN', cause: 'TIMEOUT' } });
    const d = await hk.draft();
    expect(d.res.json).toMatchObject({ status: 'OUTCOME_UNKNOWN' });
    expect((await hk.attempts(d.requestId)).map((x) => x.outcome).sort()).toEqual(['DISPATCHED', 'UNKNOWN']);
    await scan();
    await scan();
    expect(await factsOf(d.requestId)).toEqual([expect.objectContaining({ kind: 'MODEL', units: '1.0000', config_version: 1 })]);
  });
  it('a local legacy ROLLED_BACK row of a LOCAL_WRITE request (fixture, no start) is still counted through the documented legacy fallback, once', async () => {
    const a = await k.authorized();
    const legacy = await mk.localAttempt(a.requestId, new Date(Date.now() - 1000));
    await scan();
    await scan();
    expect((await factsOf(a.requestId)).map((x) => x.fact_id)).toEqual([legacy]);
  });
});
