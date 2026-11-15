import { uuidv7 } from '@pgg/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { claimServerSlot, startHeartbeat } from '../../src/heartbeat';
import { DISPATCH_GRACE_MS, sweepDispatchOnce } from '../../src/execute/dispatch-sweeper';
import {
  EXIT_MAINTENANCE_PHRASE,
  maintenanceExit,
  maintenanceInspect,
  resetAbort,
  resetDrain,
  resetStart,
  resetStatus,
  type ResetContext,
} from '../../src/reset/commands';
import { ResetRefused } from '../../src/reset/guards';
import { type Harness } from './harness';
import { hostedKit } from './hosted-kit';
import { gate, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { OPERATOR_ID, createResetCheckEnv, type ResetEnv } from './reset-kit';
import { refundKit } from './refund-kit';
// O-01 (task 27.2, R29.9, R29.11, R29.16 to R29.22, design 8.2, 8.3, 8.6): a reset with an in-flight hosted call and a running server. The drain times out, the reset ABORTS, the System stays in
// MAINTENANCE; exiting maintenance restarts, replays and releases nothing. Everything here is the real library the operator command line calls, on the disposable database pgg_reset_check.
let re: ResetEnv;
let h: Harness;
let k: ReturnType<typeof refundKit>;
let hk: ReturnType<typeof hostedKit>;
let model: ScriptedProvider;
let ctx: ResetContext;
beforeAll(async () => {
  re = await createResetCheckEnv();
  model = scriptedProvider();
  h = await re.harness({ model });
  k = refundKit(h);
  hk = hostedKit(h, k);
  ctx = { db: re.operator, operatorId: OPERATOR_ID };
}, 120_000);
afterAll(async () => {
  await h?.close();
  await re?.drop();
});
afterEach(async () => {
  await k.govern(`update system_state set mode = 'NORMAL', reset_phase = null; delete from process_heartbeats`);
});
const state = async () => (await re.owner<{ mode: string; reset_phase: string | null; entered_by: string | null }>('select mode, reset_phase, entered_by from system_state'))[0]!;
const events = (like = 'ENVIRONMENT_RESET_%') => re.owner<{ action: string; actor_id: string; payload_summary: any; resource_id: string }>(
  `select action, actor_id, payload_summary, resource_id from audit_events where action like $1 or action = 'MAINTENANCE_EXITED' order by seq`, [like]);
/** The audit sequence number now; events of one test are read relative to it, because the database is shared by the tests of this file. */
const mark = async () => Number((await re.owner<{ s: string }>('select coalesce(max(seq), 0)::text as s from audit_events'))[0]!.s);
const since = async (seq: number) => (await re.owner<{ action: string }>(`select action from audit_events where seq > $1 and (action like 'ENVIRONMENT_RESET_%' or action = 'MAINTENANCE_EXITED') order by seq`, [seq])).map((e) => e.action);
const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (err) {
    if (err instanceof ResetRefused) return err.code;
    throw err;
  }
  return 'NOT_REFUSED';
};

describe('reset start', () => {
  it('enters MAINTENANCE with the phase STARTED and one audit event naming the operator and the generation, in one transaction; a second start is refused', async () => {
    const before = (await events()).length;
    const r = await resetStart(ctx);
    expect(r.generation).toBe(h.generation);
    expect(await state()).toEqual({ mode: 'MAINTENANCE', reset_phase: 'STARTED', entered_by: OPERATOR_ID });
    const e = (await events()).slice(before);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ action: 'ENVIRONMENT_RESET_STARTED', actor_id: OPERATOR_ID, resource_id: h.generation });
    expect(e[0]!.payload_summary).toMatchObject({ operator_id: OPERATOR_ID, previous_generation: h.generation, phase: 'STARTED' });
    expect(e[0]!.payload_summary.at_utc).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(await refusal(resetStart(ctx))).toBe('ALREADY_IN_MAINTENANCE');
    expect((await events()).length).toBe(before + 1);
  });
  it('if the audit event cannot be written the reset does not start (R29.9)', async () => {
    await re.owner('revoke insert on audit_events from pgg_operator');
    try {
      expect(await refusal(resetStart(ctx))).toBe('AUDIT_WRITE_FAILED');
    } finally {
      await re.owner('grant insert on audit_events to pgg_operator');
    }
    expect(await state()).toMatchObject({ mode: 'NORMAL', reset_phase: null });
  });
  it('a command without an operator identity is refused before anything is read', async () => {
    expect(await refusal(resetStart({ db: re.operator, operatorId: '' }))).toBe('OPERATOR_ID_REQUIRED');
    expect(await state()).toMatchObject({ mode: 'NORMAL' });
  });
});

describe('O-01: a reset with an in-flight hosted call and a running server', () => {
  it('the drain times out and ABORTS; the System stays in MAINTENANCE; the call still finishes and is recorded, not released; after Quiescence and an exit nothing restarts, replays or releases', async () => {
    const start = await mark();
    const instance = uuidv7();
    await claimServerSlot(h.db, instance);
    const heartbeat = startHeartbeat(h.db, instance, { intervalMs: 80 });
    try {
      const hold = gate();
      model.script.push({ holdUntil: hold.promise });
      const calls = model.calls;
      const pending = hk.draft();
      await model.reached(calls + 1); // the provider call is in flight: reserved, DISPATCHED, with an active lease
      const inFlight = (await h.owner<{ id: string }>(`select id from action_requests where status = 'DISPATCHED' order by created_at desc limit 1`))[0]!.id;

      await resetStart(ctx);
      // New work is refused at once (R29.10).
      const refused = await h.post(h.body(), { ref: await h.ref() });
      expect(refused.status).toBe(503);

      const t0 = Date.now();
      const drain = await resetDrain(ctx, { timeoutMs: 500, pollMs: 60 });
      expect(Date.now() - t0).toBeGreaterThanOrEqual(450); // it really waited for the timeout
      expect(drain.outcome).toBe('ABORTED');
      if (drain.outcome !== 'ABORTED') throw new Error('unreachable');
      expect(drain.reason).toBe('DRAIN_TIMEOUT');
      expect(drain.blockers.map((b) => b.code).sort()).toEqual(['ACTIVE_DISPATCH_LEASE', 'LIVE_SERVER_HEARTBEAT']);
      expect(await state()).toMatchObject({ mode: 'MAINTENANCE', reset_phase: 'ABORTED' });
      const aborted = (await events()).find((e) => e.action === 'ENVIRONMENT_RESET_ABORTED')!;
      expect(aborted.actor_id).toBe(OPERATOR_ID);
      expect(aborted.payload_summary).toMatchObject({ reason: 'DRAIN_TIMEOUT', from_phase: 'STARTED' });
      expect(JSON.stringify(aborted.payload_summary.blockers)).toContain(inFlight); // the blocking request is named

      // Inspection shows the blockers and the request (R29.19).
      const inspect = await maintenanceInspect(re.operator);
      expect(inspect.checklist.quiescent).toBe(false);
      expect(inspect.checklist.liveServers).toHaveLength(1);
      expect(inspect.checklist.activeLeases.map((l) => l.requestId)).toEqual([inFlight]);
      expect(inspect.unrecordedOutcomes.map((u) => u.requestId)).toContain(inFlight);
      expect(inspect.history.map((x) => x.action)).toEqual(['ENVIRONMENT_RESET_STARTED', 'ENVIRONMENT_RESET_ABORTED']);

      // The in-flight call finishes while the System is in MAINTENANCE: its result is recorded and nothing is released (R29.22).
      hold.open();
      const d = await pending;
      expect(d.res.json.status).toBe('RESULT_RECORDED');
      expect(d.res.text).not.toContain('Hello, thank you');
      expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED');
      expect((await h.owner<{ n: string }>('select count(*) n from dispatch_leases where released_at is null'))[0]!.n).toBe('0');

      // The server is still running: another drain also times out, now with the heartbeat as its only blocker. A retry from ABORTED is recorded.
      const again = await resetDrain(ctx, { timeoutMs: 300, pollMs: 60 });
      expect(again).toMatchObject({ outcome: 'ABORTED', reason: 'DRAIN_TIMEOUT' });
      if (again.outcome !== 'ABORTED') throw new Error('unreachable');
      expect(again.blockers.map((b) => b.code)).toEqual(['LIVE_SERVER_HEARTBEAT']);

      // The operator stops the server (its row goes with a clean stop): Quiescence.
      await heartbeat.stop();
      const done = await resetDrain(ctx, { timeoutMs: 3000, pollMs: 60 });
      expect(done.outcome).toBe('QUIESCENT');
      expect(await state()).toMatchObject({ mode: 'MAINTENANCE', reset_phase: 'QUIESCENT' });
      expect(await since(start)).toEqual([
        'ENVIRONMENT_RESET_STARTED', 'ENVIRONMENT_RESET_ABORTED', 'ENVIRONMENT_RESET_DRAIN_RETRIED', 'ENVIRONMENT_RESET_ABORTED', 'ENVIRONMENT_RESET_DRAIN_RETRIED', 'ENVIRONMENT_RESET_QUIESCENT',
      ]);

      // Exit: back to NORMAL, and NOTHING restarts, replays or is released (R29.21).
      const attemptsBefore = (await h.owner<{ n: string }>('select count(*) n from execution_attempts'))[0]!.n;
      const requestsBefore = (await h.owner<{ n: string }>('select count(*) n from action_requests'))[0]!.n;
      expect(await refusal(maintenanceExit(ctx, 'exit'))).toBe('CONFIRMATION_REQUIRED');
      expect(await state()).toMatchObject({ mode: 'MAINTENANCE' });
      expect(await maintenanceExit(ctx, EXIT_MAINTENANCE_PHRASE)).toEqual({ fromPhase: 'QUIESCENT' });
      expect(await state()).toEqual({ mode: 'NORMAL', reset_phase: null, entered_by: OPERATOR_ID });
      expect((await since(start)).at(-1)).toBe('MAINTENANCE_EXITED');
      expect((await events()).at(-1)).toMatchObject({ action: 'MAINTENANCE_EXITED', actor_id: OPERATOR_ID });
      await new Promise((r) => setTimeout(r, 250)); // anything automatic would have happened by now
      expect(model.calls).toBe(calls + 1); // the provider was called once, never again
      expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED'); // not released
      expect((await h.owner<{ n: string }>(`select count(*) n from audit_events where action like 'OUTPUT_RELEASE%'`))[0]!.n).toBe('0');
      expect((await h.owner<{ n: string }>('select count(*) n from execution_attempts'))[0]!.n).toBe(attemptsBefore);
      expect((await h.owner<{ n: string }>('select count(*) n from action_requests'))[0]!.n).toBe(requestsBefore);
      // An explicit release is still required and still works.
      const released = await hk.gwRelease(d.requestId, await h.ref());
      expect(released.status).toBe(200);
    } finally {
      await heartbeat.stop();
    }
  }, 60_000);

  it('a lease left unreleased by a stopped server is cleared when the server is restarted in MAINTENANCE and its dispatch sweeper records the unknown outcome', async () => {
    const hold = gate();
    model.script.push({ holdUntil: hold.promise });
    const calls = model.calls;
    const pending = hk.draft();
    await model.reached(calls + 1);
    const id = (await h.owner<{ id: string }>(`select id from action_requests where status = 'DISPATCHED' order by created_at desc limit 1`))[0]!.id;
    await resetStart(ctx);
    // The server "crashed": the call never returns here, so the lease stays active and no server heartbeat exists.
    const blocked = await resetDrain(ctx, { timeoutMs: 250, pollMs: 50 });
    expect(blocked).toMatchObject({ outcome: 'ABORTED', reason: 'DRAIN_TIMEOUT' });
    expect(blocked.outcome === 'ABORTED' && blocked.blockers.map((b) => b.code)).toEqual(['ACTIVE_DISPATCH_LEASE']);
    // The restarted server's sweeper (allowed in MAINTENANCE until Quiescence) resolves the overdue call; the operator role itself marks nothing.
    const request = await hk.request(id);
    const due = new Date(new Date(request.dispatched_at!).getTime() + h.config.modelTimeoutMs + DISPATCH_GRACE_MS + 1);
    expect((await sweepDispatchOnce({ db: h.db, modelTimeoutMs: h.config.modelTimeoutMs, clock: () => due })).marked).toBeGreaterThanOrEqual(1);
    expect((await hk.request(id)).status).toBe('OUTCOME_UNKNOWN');
    const done = await resetDrain(ctx, { timeoutMs: 2000, pollMs: 50 });
    expect(done.outcome).toBe('QUIESCENT');
    expect((await resetStatus(re.operator)).checklist.outcomeUnknown).toBeGreaterThanOrEqual(1);
    hold.open();
    await pending;
  }, 60_000);
});

describe('phases and cancellation (R29.16, R29.18, R29.24)', () => {
  it('no command skips a phase or needs less than its confirmation, and the mode cannot be changed outside the governance lock', async () => {
    expect(await refusal(resetDrain(ctx, { timeoutMs: 100 }))).toBe('NOT_IN_MAINTENANCE');
    await resetStart(ctx);
    const noSkip = await refusal(maintenanceExit(ctx, 'wrong'));
    expect(noSkip).toBe('CONFIRMATION_REQUIRED');
    await expect(re.operator.updateTable('system_state').set({ mode: 'NORMAL' }).execute()).rejects.toMatchObject({ code: 'PGG02' }); // not under the governance lock: the guard trigger refuses
  });
  it('Ctrl-C (the abort signal) during a drain aborts the reset; the System stays in MAINTENANCE; an abort outside a reset is refused', async () => {
    expect(await refusal(resetAbort(ctx, 'OPERATOR_ABORT'))).toBe('NOT_IN_MAINTENANCE');
    await resetStart(ctx);
    await k.govern(`insert into process_heartbeats (process, instance_id) values ('server', '${uuidv7()}')`); // a server that never goes away
    const controller = new AbortController();
    const drain = resetDrain(ctx, { timeoutMs: 60_000, pollMs: 50, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 200));
    controller.abort();
    const r = await drain;
    expect(r).toMatchObject({ outcome: 'ABORTED', reason: 'OPERATOR_INTERRUPTED' });
    expect(await state()).toMatchObject({ mode: 'MAINTENANCE', reset_phase: 'ABORTED' });
    expect((await events()).at(-1)).toMatchObject({ action: 'ENVIRONMENT_RESET_ABORTED', actor_id: OPERATOR_ID });
    expect(await refusal(resetAbort(ctx, 'OPERATOR_ABORT'))).toBe('WRONG_PHASE'); // already aborted
  });
  it('an abort right after start (cancel) leaves MAINTENANCE and records it; maintenance exit then returns to service', async () => {
    await resetStart(ctx);
    expect(await resetAbort(ctx, 'OPERATOR_ABORT')).toEqual({ fromPhase: 'STARTED' });
    expect(await state()).toMatchObject({ mode: 'MAINTENANCE', reset_phase: 'ABORTED' });
    expect((await events()).at(-1)!.payload_summary).toMatchObject({ reason: 'OPERATOR_ABORT', from_phase: 'STARTED' });
    expect(await maintenanceExit(ctx, EXIT_MAINTENANCE_PHRASE)).toEqual({ fromPhase: 'ABORTED' });
    expect(await state()).toMatchObject({ mode: 'NORMAL', reset_phase: null });
  });
});
