import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { govKit } from './gov-kit';
import { IDS, startHarness, type Harness } from './harness';
import { hostedKit, OUTBOX_DESTINATION } from './hosted-kit';
import { DRAFT_TEXT, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { refundKit } from './refund-kit';
// D1 (the server-owned operation registry) and D2 (publishing), tasks 18.1 and 19.2: the secondary outbox scenario of R28 is a LOCAL write of
// explicitly submitted draft text, bound by the approval to the exact content and destination. Nothing is sent, and the protected output table
// is never read by the publish path.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
let hk: ReturnType<typeof hostedKit>;
let model: ScriptedProvider;
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model });
  k = refundKit(h);
  g = govKit(h, k);
  hk = hostedKit(h, k);
}, 120_000);
afterAll(async () => { await g.closeOpen(); await g.resetBaseline(); await h.close(); });
const publishBody = (message: string, over: Record<string, unknown> = {}, params: Record<string, string> = {}) =>
  h.body({ action_type: 'TOOL_INVOCATION', resource_type: 'TOOL', resource_id: IDS.publishTool, operation: 'EXTERNAL_COMMUNICATION', requested_fields: [], params: { message, destination: OUTBOX_DESTINATION, ...params }, idempotency_key: k.newKey(), ...over });
async function publish(message: string, over: Record<string, unknown> = {}, params: Record<string, string> = {}) {
  const ref = await h.ref();
  const body = publishBody(message, over, params);
  const res = await h.post(body, { ref });
  const task = res.json?.request_id ? await k.taskOf(res.json.request_id) : undefined;
  return { res, body, ref, requestId: res.json?.request_id as string, taskId: task?.id ?? '', digest: task ? Buffer.from(task.request_digest).toString('hex') : '' };
}
const outboxRows = (id?: string) => h.owner<{ body: string; synthetic: boolean; delivered: boolean }>(id ? 'select body, synthetic, delivered from customer_messages_demo where request_id = $1' : 'select body, synthetic, delivered from customer_messages_demo', id ? [id] : []);

describe('D1: the operation registry decides the class, and unsupported combinations are refused before any reservation', () => {
  it('a registered Tool with a supported-looking permission but an operation the registry has no handler for is rejected as unsupported_operation: nothing stored, no mapping, no provider call', async () => {
    // A Permission for the draft Tool with operation DESTRUCTIVE makes the policy REQUIRE_APPROVAL, which would normally create an approval task.
    const added = await g.apply((d) => {
      const old = d.permissions.find((p: any) => p.id === '00000000-0000-4000-8000-000000000204');
      d.permissions.push({ ...old, id: '00000000-0000-4000-8000-0000000002ee', operation: 'DESTRUCTIVE' });
    }, { bumpPolicy: true });
    expect(added.status).toBe(200);
    try {
      const reqs = await k.count('select count(*) n from action_requests');
      const maps = await k.count('select count(*) n from idempotency_mappings');
      const calls = model.calls;
      const body = hk.draftBody({ operation: 'DESTRUCTIVE', idempotency_key: k.newKey() });
      const r = await h.post(body, { ref: await h.ref() });
      expect(r.status).toBe(422);
      expect(r.json.error).toBe('unsupported_operation');
      expect(await k.count('select count(*) n from action_requests')).toBe(reqs);
      expect(await k.count('select count(*) n from idempotency_mappings')).toBe(maps);
      expect(await k.count(`select count(*) n from execution_attempts where kind = 'HOSTED' and created_at > now() - interval '1 minute' and request_id not in (select id from action_requests)`)).toBe(0);
      expect(model.calls).toBe(calls);
      expect(await k.count(`select count(*) n from audit_events where action = 'REQUEST_REJECTED' and payload_summary->>'reason' = 'unsupported tool and operation combination'`)).toBeGreaterThanOrEqual(1);
    } finally {
      await k.gov('demo-admin', 'permissions/revoke', { permission_id: '00000000-0000-4000-8000-0000000002ee', reason: 'S4 registry test' });
    }
  });
  it('the publish Tool is LOCAL_WRITE, never hosted, and no provider call is made for it', async () => {
    const calls = model.calls;
    const p = await publish(DRAFT_TEXT);
    expect(p.res.json).toMatchObject({ decision: 'REQUIRE_APPROVAL', status: 'AWAITING_APPROVAL', primary_reason_code: 'HUMAN_APPROVAL_REQUIRED' });
    expect((await hk.request(p.requestId)).action_class).toBe('LOCAL_WRITE');
    expect(model.calls).toBe(calls);
  });
});

describe('R28 and D2: publishing draft text to the Demonstration Outbox', () => {
  it('without approval it is REQUIRE_APPROVAL (R28.3); approved and executed it writes ONE synthetic, undelivered row with exactly the approved text, and a second execute adds nothing', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    try {
      // The draft text comes from a successful authorized release, and is then submitted explicitly. The publish path never reads model_outputs:
      // the application role loses SELECT on it for the whole publication to prove it.
      const d = await hk.draft();
      const text = d.res.json.output.text as string;
      await h.owner('REVOKE SELECT ON model_outputs FROM pgg_app');
      let id: string;
      try {
        const p = await publish(text);
        id = p.requestId;
        expect((await k.decide(p.taskId, 'demo-requester', { decision: 'APPROVE', request_digest: p.digest })).json.error).toBe('REQUESTER_CANNOT_APPROVE');
        const a = await k.decide(p.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: p.digest });
        expect(a.status).toBe(200);
        const ex = await k.execute(id, p.ref);
        expect(ex.json).toMatchObject({ status: 'EXECUTED', receipt: { operation_type: 'PUBLISH_TO_DEMO_OUTBOX', target_ref: OUTBOX_DESTINATION } });
        expect(JSON.stringify(ex.json.receipt)).not.toContain(text); // the receipt carries no content
      } finally {
        await h.owner('GRANT SELECT ON model_outputs TO pgg_app');
      }
      expect(await outboxRows(id)).toEqual([{ body: text, synthetic: true, delivered: false }]);
      expect((await k.execute(id, await h.ref())).json.primary_reason_code).toBe('ACTION_ALREADY_EXECUTED');
      expect(await outboxRows(id)).toHaveLength(1);
      expect(await k.count('select count(*) n from customer_messages_demo where request_id = $1', [id])).toBe(1);
      expect(spy).not.toHaveBeenCalled(); // no network call of any kind (R28.5)
    } finally {
      spy.mockRestore();
    }
  });
  it('the approval is bound to the exact content and destination: changed text is a NEW request with a new digest and needs its own approval; the first approval cannot execute it', async () => {
    const one = await publish('First approved message text for the demo outbox.');
    await k.decide(one.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: one.digest });
    const two = await publish('Second, different message text for the demo outbox.');
    expect(two.digest).not.toBe(one.digest);
    const noApproval = await k.execute(two.requestId, two.ref);
    expect(noApproval.json).toMatchObject({ status: 'AWAITING_APPROVAL', primary_reason_code: 'HUMAN_APPROVAL_REQUIRED' });
    const approval = await k.approvalOf(one.requestId);
    expect((await k.execute(two.requestId, two.ref, approval!.id)).json.error).toBe('APPROVAL_REQUEST_MISMATCH');
    expect(await outboxRows(two.requestId)).toHaveLength(0);
    // The same key with changed text is a conflict, never a quiet substitution (R34.5).
    const conflict = await h.post({ ...one.body, params: { message: 'Tampered text after approval, same idempotency key.', destination: OUTBOX_DESTINATION } }, { ref: await h.ref() });
    expect(conflict.json.error).toBe('IDEMPOTENCY_KEY_CONFLICT');
    // The approver sees the exact text and destination, as plain text.
    const queue = (await k.api('demo-business-owner', 'GET', '/api/v1/approval-tasks')).json.tasks.find((t: any) => t.requestId === two.requestId);
    expect(queue.parameters).toEqual(expect.arrayContaining([{ field: 'message', value: 'Second, different message text for the demo outbox.', classification: 'INTERNAL' }, { field: 'destination', value: OUTBOX_DESTINATION, classification: 'INTERNAL' }]));
  });
  it('invalid publication parameters are refused before anything is stored: another destination, an over-long message, control characters, an extra key', async () => {
    const reqs = await k.count('select count(*) n from action_requests');
    for (const [name, p] of [
      ['another destination', await publish(DRAFT_TEXT, {}, { destination: 'https://example.test/hook' })],
      ['an extra key', await publish(DRAFT_TEXT, {}, { cc: 'someone' })],
      ['control characters', await publish('bad\u0007text')],
      ['an empty message', await publish('   ')],
      ['an over-long message', await publish('m'.repeat(2001))],
    ] as const) expect(p.res.status, name).toBe(400);
    expect(await k.count('select count(*) n from action_requests')).toBe(reqs);
  });
  it('model-generated markup is stored and returned as plain text, never interpreted', async () => {
    const markup = '<img src=x onerror=alert(1)> Hello <script>alert(1)</script> & thanks';
    const p = await publish(markup);
    await k.decide(p.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: p.digest });
    expect((await k.execute(p.requestId, p.ref)).json.status).toBe('EXECUTED');
    expect((await outboxRows(p.requestId))[0]!.body).toBe(markup);
    const view = await k.api('demo-requester', 'GET', '/api/v1/outbox');
    expect(view.status).toBe(200);
    expect(view.headers['content-type']).toContain('application/json'); // JSON text, not HTML
    expect(view.json.label).toMatch(/not (sent|delivered)|Nothing here was sent/i);
    expect(view.json.entries.find((e: any) => e.requestId === p.requestId)).toMatchObject({ body: markup, synthetic: true, delivered: false });
    expect((await k.api('demo-business-owner', 'GET', '/api/v1/outbox')).json.entries.some((e: any) => e.requestId === p.requestId)).toBe(true); // privileged roles see all
  });
});
