import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sweepDispatchOnce, DISPATCH_GRACE_MS } from '../../src/execute/dispatch-sweeper';
import { recordResult, type DispatchTicket } from '../../src/execute/hosted';
import { startPeriodic } from '../../src/governance/sweeper';
import { createFaultDb } from './faults';
import { IDS, startHarness, type Harness } from './harness';
import { hostedKit } from './hosted-kit';
import { DRAFT_TEXT, gate, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { refundKit } from './refund-kit';
// Tasks 17 and 18.1: every unknown or failed outcome, the dispatch sweeper, K-04, H-09 and the bounded, idempotent recording of results (D5).
// The provider is a scripted double with deterministic gates, the sweeper clock is a seam, and failures are injected through the driver wrapper.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let hk: ReturnType<typeof hostedKit>;
let model: ScriptedProvider;
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model });
  k = refundKit(h);
  hk = hostedKit(h, k);
}, 120_000);
afterAll(async () => h.close());
const TIMEOUT = 30_000;
/** The moment the sweeper treats a DISPATCHED request as past its grace, from the request's own recorded dispatch time. */
const dueAt = async (id: string, deltaMs = 1) => // +1 ms: the database keeps microseconds and JavaScript dates do not
  new Date(new Date((await hk.request(id)).dispatched_at!).getTime() + TIMEOUT + DISPATCH_GRACE_MS + deltaMs);
const sweep = (clock: Date) => sweepDispatchOnce({ db: h.db, modelTimeoutMs: TIMEOUT, clock: () => clock });

describe('every adapter outcome ends in exactly one recorded state, with one provider call', () => {
  it.each([
    ['an ambiguous result (timeout, 5xx, reset)', { kind: 'UNKNOWN', cause: 'TIMEOUT' } as const, 'OUTCOME_UNKNOWN', 'outcome_unknown', ['DISPATCHED', 'UNKNOWN']],
    ['a definite provider rejection', { kind: 'FAILED', failure: 'PROVIDER_REJECTED' } as const, 'FAILED', 'failed', ['DISPATCHED', 'PROVIDER_FAILED']],
    ['a complete but malformed response', { kind: 'FAILED', failure: 'MALFORMED_PROVIDER_RESPONSE' } as const, 'FAILED', 'failed', ['DISPATCHED', 'PROVIDER_FAILED']],
  ])('%s', async (_name, outcome, status, hostedState, attemptRows) => {
    model.script.push({ outcome });
    const n = model.calls;
    const d = await hk.draft();
    expect(d.res.json).toMatchObject({ status, hosted_state: hostedState });
    expect(d.res.json.output).toBeUndefined();
    expect(model.calls - n).toBe(1);
    expect((await hk.attempts(d.requestId)).map((a) => a.outcome).sort()).toEqual([...attemptRows].sort());
    expect(await hk.output(d.requestId)).toBeUndefined(); // an unknown or failed outcome never creates a releasable output (R32.15)
    // Nothing redispatches: a matching retry, an /execute and a /release all give status only and leave the call count alone.
    const retry = await h.post(d.body, { ref: await h.ref() });
    expect(retry.json).toMatchObject({ request_id: d.requestId, status, hosted_state: hostedState, replay: true });
    expect((await k.execute(d.requestId, await h.ref())).json.output).toBeUndefined();
    const rel = await hk.gwRelease(d.requestId, await h.ref());
    expect(rel.json).toMatchObject({ status, release: 'NOT_AVAILABLE' });
    expect(rel.json.output).toBeUndefined();
    expect(model.calls - n).toBe(1);
  });
  it('a provider module that throws records nothing as a result: the request stays DISPATCHED for the sweeper and the provider is not called again', async () => {
    model.script.push({ throws: new Error('provider adapter bug (test injection)') });
    const n = model.calls;
    const d = await hk.draft();
    expect(d.res.status).toBe(500);
    const id = (await h.owner<{ id: string }>('select id from action_requests where idempotency_key = $1', [d.key]))[0]!.id;
    expect((await hk.request(id)).status).toBe('DISPATCHED');
    expect(model.calls - n).toBe(1);
    expect((await sweep(await dueAt(id))).marked).toBeGreaterThanOrEqual(1);
    expect((await hk.request(id)).status).toBe('OUTCOME_UNKNOWN');
    expect(model.calls - n).toBe(1);
  });
});

describe('K-04 and H-09: a late provider result is evidence only and is never released', () => {
  it('the sweeper declares OUTCOME_UNKNOWN while the call is still in flight; the late result is appended as sanitized metadata, the request stays OUTCOME_UNKNOWN, and nothing is released or called again', async () => {
    const hold = gate();
    model.script.push({ holdUntil: hold.promise });
    const n = model.calls;
    const call = hk.draft();
    await model.reached(n + 1);
    const id = (await h.owner<{ id: string }>(`select id from action_requests where status = 'DISPATCHED' order by created_at desc limit 1`))[0]!.id;
    // In flight and inside the timeout: nothing is marked, and the status says in_flight.
    await sweep(await dueAt(id, -1)); // other requests left DISPATCHED by earlier tests may be due; THIS one is not
    expect((await hk.request(id)).status).toBe('DISPATCHED');
    expect((await k.lookup('id', id, await h.ref())).json).toMatchObject({ status: 'DISPATCHED', hosted_state: 'in_flight' });
    // Past the grace: the sweeper writes the terminal unknown outcome. It never calls the provider.
    expect((await sweep(await dueAt(id))).marked).toBeGreaterThanOrEqual(1);
    expect((await hk.request(id)).status).toBe('OUTCOME_UNKNOWN');
    hold.open(); // the provider finally answers
    const d = await call;
    expect(d.res.json).toMatchObject({ status: 'OUTCOME_UNKNOWN', hosted_state: 'outcome_unknown' });
    expect(d.res.json.output).toBeUndefined();
    expect(d.res.text).not.toContain(DRAFT_TEXT);
    expect((await hk.request(id)).status).toBe('OUTCOME_UNKNOWN');
    expect(await hk.output(id)).toBeUndefined();
    const late = await h.owner<{ summary: any; dispatch_attempt_id: string }>('select summary, dispatch_attempt_id from late_results where request_id = $1', [id]);
    expect(late).toHaveLength(1);
    expect(late[0]!.summary).toMatchObject({ operation: 'DRAFT_REPLY', outcome_class: 'COMPLETED', output_length: DRAFT_TEXT.length, output_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(JSON.stringify(late[0]!.summary)).not.toContain(DRAFT_TEXT);
    const a = await hk.attempts(id);
    expect(a.map((x) => x.outcome).sort()).toEqual(['DISPATCHED', 'UNKNOWN']); // one terminal outcome per dispatch attempt: the late result is NOT a second one
    expect(late[0]!.dispatch_attempt_id).toBe(a.find((x) => x.outcome === 'DISPATCHED')!.attempt_id);
    // H-09: intake retry says outcome_unknown and dispatches nothing; /release gives status only; the call count did not move.
    const retry = await h.post(d.body, { ref: await h.ref() });
    expect(retry.json).toMatchObject({ request_id: id, status: 'OUTCOME_UNKNOWN', hosted_state: 'outcome_unknown', replay: true });
    expect(retry.text).not.toContain(DRAFT_TEXT);
    const rel = await hk.gwRelease(id, await h.ref());
    expect(rel.json).toMatchObject({ status: 'OUTCOME_UNKNOWN', release: 'NOT_AVAILABLE' });
    expect(rel.text).not.toContain(DRAFT_TEXT);
    expect(model.calls).toBe(n + 1);
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'HOSTED_LATE_RESULT'`, [id])).toBe(1);
  });
  it('A-01 (hosted): when the reservation audit event cannot be written there is no request, no reservation and no provider call (R16.5, R32.1)', async () => {
    const n = model.calls;
    const reqs = await k.count('select count(*) n from action_requests');
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let d;
    try {
      d = await hk.draft();
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(d.res.status).toBe(503);
    expect(d.res.json.error).toBe('AUDIT_WRITE_FAILED');
    expect(model.calls).toBe(n);
    expect(await k.count('select count(*) n from action_requests')).toBe(reqs);
    expect(await k.count(`select count(*) n from execution_attempts where kind = 'HOSTED' and request_id not in (select id from action_requests)`)).toBe(0);
    expect((await hk.draft()).res.json.status).toBe('EXECUTED'); // the same call succeeds once audit works
  });
});

describe('the dispatch sweeper', () => {
  it('marks only a DISPATCHED request past model_timeout + 15 s, once, writes one audit event, never calls the provider, and skips a row another transaction holds', async () => {
    const hold = gate();
    model.script.push({ holdUntil: hold.promise });
    const n = model.calls;
    const call = hk.draft();
    await model.reached(n + 1);
    const id = (await h.owner<{ id: string }>(`select id from action_requests where status = 'DISPATCHED' order by created_at desc limit 1`))[0]!.id;
    const held = await k.holdRequestRow(id);
    try {
      await sweep(await dueAt(id)); // SKIP LOCKED: it never waits for the held row, so it returns at once and leaves it for a later sweep
      expect((await hk.request(id)).status).toBe('DISPATCHED');
    } finally {
      await held.release();
    }
    expect((await hk.request(id)).status).toBe('DISPATCHED');
    expect((await sweep(await dueAt(id))).marked).toBeGreaterThanOrEqual(1);
    expect((await hk.request(id)).status).toBe('OUTCOME_UNKNOWN');
    await sweep(await dueAt(id)); // idempotent: a second sweep writes nothing more for this request
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'HOSTED_OUTCOME_UNKNOWN'`, [id])).toBe(1);
    hold.open();
    await call;
    expect(model.calls).toBe(n + 1);
    // A stored result is never touched by the sweeper (it only looks at DISPATCHED).
    const ok = await hk.draft();
    expect((await sweep(new Date(Date.now() + 10 * 3600_000))).marked).toBe(0);
    expect((await hk.request(ok.requestId)).status).toBe('EXECUTED');
  });
  it('a storage failure while sweeping rolls the batch back whole and the next sweep succeeds', async () => {
    const hold = gate();
    model.script.push({ holdUntil: hold.promise });
    const n = model.calls;
    const call = hk.draft();
    await model.reached(n + 1);
    const id = (await h.owner<{ id: string }>(`select id from action_requests where status = 'DISPATCHED' order by created_at desc limit 1`))[0]!.id;
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    try {
      await expect(sweep(await dueAt(id))).rejects.toBeTruthy();
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect((await hk.request(id)).status).toBe('DISPATCHED'); // nothing half-written
    expect(await hk.attempts(id)).toHaveLength(1);
    expect((await sweep(await dueAt(id))).marked).toBeGreaterThanOrEqual(1);
    expect((await hk.request(id)).status).toBe('OUTCOME_UNKNOWN');
    hold.open();
    await call;
  });
  it('the production scheduler runs its work with NO callback supplied, reports errors and keeps going, and stop() lets a running step finish and starts no further one', async () => {
    let runs = 0;
    const bare = startPeriodic(async () => { runs += 1; }, { intervalMs: 2 }); // no onResult, no onError: the work must still happen
    await vi.waitFor(() => expect(runs).toBeGreaterThanOrEqual(3), { timeout: 5000, interval: 5 });
    await bare.stop();
    const stopped = runs;
    await new Promise((r) => setTimeout(r, 20)); // the only wall-clock wait in this file: it proves NOTHING more runs after stop()
    expect(runs).toBe(stopped);
    const errors: string[] = [];
    let n2 = 0;
    const flaky = startPeriodic(async () => { n2 += 1; if (n2 === 1) throw new Error('storage down'); }, { intervalMs: 2, onError: (e) => errors.push((e as Error).message) });
    await vi.waitFor(() => expect(n2).toBeGreaterThanOrEqual(3), { timeout: 5000, interval: 5 });
    await flaky.stop();
    expect(errors).toEqual(['storage down']);
    const stepGate = gate();
    let finished = false;
    const slow = startPeriodic(async () => { await stepGate.promise; finished = true; }, { intervalMs: 1 });
    await vi.waitFor(() => expect(finished).toBe(false), { timeout: 1000, interval: 5 });
    await new Promise((r) => setTimeout(r, 15));
    const stopping = slow.stop();
    stepGate.open();
    await stopping;
    expect(finished).toBe(true); // stop() waited for the running step to finish whole
  });
});

describe('D5: recording a result is bounded, idempotent, and never repeats the provider call', () => {
  async function withFaults(plan: Parameters<typeof createFaultDb>[1], fn: (x: { h2: Harness; m2: ScriptedProvider; hk2: ReturnType<typeof hostedKit>; k2: ReturnType<typeof refundKit> }) => Promise<void>) {
    const m2 = scriptedProvider();
    const h2 = await startHarness({ model: m2, recheckMs: 50 }, {}, { makeDb: (url) => createFaultDb(url, plan, { max: 10 }) });
    try {
      const k2 = refundKit(h2);
      await fn({ h2, m2, hk2: hostedKit(h2, k2), k2 });
    } finally {
      await h2.close();
    }
  }
  it('a transient failure of the recording is retried (same dispatch attempt, one SUCCEEDED row) and the provider is called exactly once', async () => {
    await withFaults({ kind: 'failStatement', when: /insert into "model_outputs"/, code: '40001' }, async ({ m2, hk2 }) => {
      const d = await hk2.draft();
      expect(d.res.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
      expect(m2.calls).toBe(1);
      expect((await hk2.attempts(d.requestId)).map((a) => a.outcome).sort()).toEqual(['DISPATCHED', 'SUCCEEDED']);
    });
  });
  it('when recording stays unavailable (3 finite attempts) the request is left DISPATCHED, the answer says outcome_unknown, nothing is redispatched, and the sweeper resolves it', async () => {
    await withFaults({ kind: 'failStatement', when: /insert into "model_outputs"/, code: '40001', times: 3 }, async ({ h2, m2, hk2 }) => {
      const d = await hk2.draft();
      expect(d.res.json).toMatchObject({ status: 'DISPATCHED', hosted_state: 'outcome_unknown' });
      expect(d.res.json.output).toBeUndefined();
      expect(m2.calls).toBe(1);
      expect((await hk2.request(d.requestId)).status).toBe('DISPATCHED');
      // R32.7: the status of a request that stayed DISPATCHED past its timeout is reported as outcome_unknown, though nothing could be written.
      await h2.owner(`update action_requests set dispatched_at = now() - interval '1 hour' where id = $1`, [d.requestId]);
      expect((await refundKit(h2).lookup('id', d.requestId, await h2.ref())).json).toMatchObject({ status: 'DISPATCHED', hosted_state: 'outcome_unknown' });
      await h2.owner(`update action_requests set dispatched_at = now() where id = $1`, [d.requestId]);
      const retry = await h2.post(d.body, { ref: await h2.ref() });
      expect(retry.json).toMatchObject({ status: 'DISPATCHED', replay: true });
      expect(m2.calls).toBe(1);
      const due = new Date(new Date((await hk2.request(d.requestId)).dispatched_at!).getTime() + TIMEOUT + DISPATCH_GRACE_MS);
      expect((await sweepDispatchOnce({ db: h2.db, modelTimeoutMs: TIMEOUT, clock: () => new Date(due.getTime() + 1) })).marked).toBeGreaterThanOrEqual(1);
      expect((await hk2.request(d.requestId)).status).toBe('OUTCOME_UNKNOWN');
      expect(m2.calls).toBe(1);
    });
  });
  it('an ambiguous COMMIT of the result (it committed, the acknowledgement was lost): the durable evidence is read first, the result is recorded ONCE and is NOT classified late', async () => {
    await withFaults({ kind: 'dropResponseAfterCommit', when: /insert into "model_outputs"/ }, async ({ h2, m2, hk2 }) => {
      const d = await hk2.draft();
      expect(d.res.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' }); // recorded, then released
      expect(m2.calls).toBe(1);
      expect((await hk2.attempts(d.requestId)).map((a) => a.outcome).sort()).toEqual(['DISPATCHED', 'SUCCEEDED']);
      expect(await h2.owner('select 1 from late_results where request_id = $1', [d.requestId])).toHaveLength(0);
      expect(await h2.owner(`select 1 from audit_events where request_id = $1 and action = 'HOSTED_LATE_RESULT'`, [d.requestId])).toHaveLength(0);
      expect(await h2.owner(`select 1 from audit_events where request_id = $1 and action = 'HOSTED_RESULT_RECORDED'`, [d.requestId])).toHaveLength(1);
    });
  });
  it('recording the SAME result again (a retry after an unconfirmed write) is idempotent: it is recorded, NOT classified late, and writes nothing more', async () => {
    const d = await hk.draft();
    const dispatch = (await hk.attempts(d.requestId)).find((x) => x.outcome === 'DISPATCHED')!;
    const ticket = { requestId: d.requestId, dispatchAttemptId: dispatch.attempt_id, policyVersion: 'x' } as unknown as DispatchTicket;
    const again = await recordResult({ db: h.db, config: h.config, model }, ticket, { kind: 'COMPLETED', text: DRAFT_TEXT });
    expect(again).toEqual({ state: 'RESULT_RECORDED' });
    expect(await h.owner('select 1 from late_results where request_id = $1', [d.requestId])).toHaveLength(0);
    expect(await hk.attempts(d.requestId)).toHaveLength(2);
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action in ('HOSTED_RESULT_RECORDED', 'HOSTED_LATE_RESULT')`, [d.requestId])).toBe(1);
    // ...and recording an UNKNOWN for an attempt that already has a result changes nothing either.
    expect(await recordResult({ db: h.db, config: h.config, model }, ticket, { kind: 'UNKNOWN', cause: 'TIMEOUT' })).toEqual({ state: 'RESULT_RECORDED' });
    expect(await hk.attempts(d.requestId)).toHaveLength(2);
  });
  it('the database refuses a second dispatch row and a second terminal outcome for one dispatch attempt, whatever code tried to write it', async () => {
    const d = await hk.draft();
    const [disp] = await hk.attempts(d.requestId).then((a) => a.filter((x) => x.outcome === 'DISPATCHED'));
    const second = (sql: string) => h.owner(sql).then(() => 'ok', (e: { message?: string }) => e.message ?? 'error');
    expect(await second(`insert into execution_attempts (attempt_id, request_id, kind, outcome) values (gen_random_uuid(), '${d.requestId}', 'HOSTED', 'DISPATCHED')`)).toMatch(/execution_attempts_one_dispatch/);
    expect(await second(`insert into execution_attempts (attempt_id, request_id, kind, outcome, dispatch_attempt_id) values (gen_random_uuid(), '${d.requestId}', 'HOSTED', 'UNKNOWN', '${disp!.attempt_id}')`)).toMatch(/execution_attempts_one_outcome/);
    expect(await second(`insert into execution_attempts (attempt_id, request_id, kind, outcome, dispatch_attempt_id) values (gen_random_uuid(), '${IDS.refundTool}', 'HOSTED', 'UNKNOWN', '${disp!.attempt_id}')`)).toMatch(/violates/); // another request's id cannot reference it
    expect(await second(`update execution_attempts set outcome = 'UNKNOWN' where attempt_id = '${disp!.attempt_id}'`)).toMatch(/./); // append-only
    expect(await hk.attempts(d.requestId)).toHaveLength(2);
  });
});
