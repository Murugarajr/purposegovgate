import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXIT_MAINTENANCE_PHRASE, maintenanceExit, resetStart, type ResetContext } from '../../src/reset/commands';
import { type Harness } from './harness';
import { hostedKit } from './hosted-kit';
import { DRAFT_TEXT, gate, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { OPERATOR_ID, createResetCheckEnv, type ResetEnv } from './reset-kit';
import { refundKit } from './refund-kit';
// H-07 (task 27.2, test 5, R29.10, R29.21, R32.11): a release during maintenance. Maintenance is entered and left with the real operator commands (`reset start`, `maintenance exit`), on the
// disposable database pgg_reset_check. The hosted result is recorded, never released during maintenance; after the exit nothing is released until an explicit /release call.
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
const releaseEvents = (id: string) => re.owner<{ action: string; reason_code: string | null }>(`select action, reason_code from audit_events where request_id = $1 and action like 'OUTPUT_RELEASE%'`, [id]);

describe('H-07: release during maintenance', () => {
  it('/release during maintenance gives ENVIRONMENT_RESET_IN_PROGRESS and no output; after the exit nothing is released until an explicit /release call', async () => {
    // A hosted draft whose provider call is in flight when the reset starts; its result is recorded during maintenance (R29.22) but cannot be released.
    const hold = gate();
    model.script.push({ holdUntil: hold.promise });
    const calls = model.calls;
    const pending = hk.draft();
    await model.reached(calls + 1);
    await resetStart(ctx);
    hold.open();
    const d = await pending;
    expect(d.res.json.status).toBe('RESULT_RECORDED');
    expect(d.res.text).not.toContain(DRAFT_TEXT);
    expect(await hk.output(d.requestId)).toBeDefined(); // stored, held back

    // Both release routes refuse, with the maintenance reason, no output, and no release event.
    const viaGateway = await hk.gwRelease(d.requestId, await h.ref());
    expect(viaGateway.status).toBe(503);
    expect(viaGateway.json.error).toBe('ENVIRONMENT_RESET_IN_PROGRESS');
    expect(viaGateway.text).not.toContain(DRAFT_TEXT);
    expect(viaGateway.json.output).toBeUndefined();
    const viaUi = await hk.uiRelease('demo-requester', d.requestId);
    expect(viaUi.status).toBe(503);
    expect(viaUi.text).not.toContain(DRAFT_TEXT);
    expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED');
    expect(await releaseEvents(d.requestId)).toEqual([]);
    expect(await hk.reevals(d.requestId)).toEqual([]); // not even a Re-evaluation Record: the refusal comes first

    // Leaving maintenance restarts nothing and releases nothing.
    await maintenanceExit(ctx, EXIT_MAINTENANCE_PHRASE);
    await new Promise((r) => setTimeout(r, 300)); // anything automatic would have happened by now
    expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED');
    expect(await releaseEvents(d.requestId)).toEqual([]);
    expect(model.calls).toBe(calls + 1); // the provider was called once and is not called again

    // Only an explicit /release releases it, with its own authorization recheck, and still without another provider call.
    const released = await hk.gwRelease(d.requestId, await h.ref());
    expect(released.status).toBe(200);
    expect(released.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
    expect(released.json.output.text).toBe(DRAFT_TEXT);
    expect((await hk.request(d.requestId)).status).toBe('EXECUTED');
    expect((await releaseEvents(d.requestId)).length).toBeGreaterThanOrEqual(1);
    expect(model.calls).toBe(calls + 1);
  }, 60_000);
});
