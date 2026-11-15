import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { hostedKit } from './hosted-kit';
import { startHarness, type Harness } from './harness';
import { DRAFT_TEXT, gate, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { refundKit } from './refund-kit';
// S4 amendment D7: the agent keeps its shorter timeout. A caller that gives up (an HTTP abort) does NOT cancel the gateway's work and does NOT cause a
// replacement request or a second provider call. The caller then polls with its ORIGINAL identity. The abort is triggered by the provider call
// having started, never by a timer, and the work is released by a gate.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let hk: ReturnType<typeof hostedKit>;
let model: ScriptedProvider;
let base: string;
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model });
  k = refundKit(h);
  hk = hostedKit(h, k);
  await h.app.listen({ port: 0, host: '127.0.0.1' }); // a real socket: an abort here is a real client disconnect
  base = `http://127.0.0.1:${(h.app.server.address() as AddressInfo).port}`;
}, 120_000);
afterAll(async () => h.close());
describe('D7: the caller gives up; the gateway keeps going', () => {
  it('after the caller aborts, the one provider call completes, the result is recorded and released, no second request or call is made, and the original identity yields the stored draft', async () => {
    const hold = gate();
    model.script.push({ holdUntil: hold.promise });
    const n = model.calls;
    const ref = await h.ref();
    const body = hk.draftBody({ idempotency_key: k.newKey() });
    const abort = new AbortController();
    const call = fetch(`${base}/gw/v1/actions`, {
      method: 'POST', signal: abort.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${h.secrets.integrationKey}`, 'x-pgg-requester-session': ref },
      body: JSON.stringify(body),
    }).then(() => 'answered', (e: Error) => e.name);
    await model.reached(n + 1); // the provider call is in flight, so the reservation committed
    abort.abort(); // the caller gives up (its own shorter timeout)
    expect(await call).toBe('AbortError');
    const id = (await h.owner<{ id: string }>('select id from action_requests where idempotency_key = $1', [body.idempotency_key as string]))[0]!.id;
    expect((await hk.request(id)).status).toBe('DISPATCHED'); // the work did not stop
    hold.open();
    await vi.waitFor(async () => expect((await hk.request(id)).status).toBe('EXECUTED'), { timeout: 15_000, interval: 25 }); // recorded and released with nobody listening
    expect(model.calls - n).toBe(1);
    // The caller polls by its ORIGINAL key: it finds the same request, with a status and no output, and never creates a replacement.
    const byKey = await k.lookup('key', body.idempotency_key as string, await h.ref());
    expect(byKey.json).toMatchObject({ request_id: id, status: 'EXECUTED', hosted_state: 'released' });
    expect(byKey.text).not.toContain(DRAFT_TEXT);
    const retry = await h.post(body, { ref: await h.ref() }); // a matching retry resolves to the original: status only
    expect(retry.json).toMatchObject({ request_id: id, replay: true });
    expect(retry.json.output).toBeUndefined();
    // The stored draft is fetched by a release request, which never calls the model.
    const rel = await hk.gwRelease(id, await h.ref());
    expect(rel.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
    expect(rel.json.output.text).toBe(DRAFT_TEXT);
    expect(await k.count('select count(*) n from action_requests where idempotency_key = $1', [body.idempotency_key as string])).toBe(1);
    expect(model.calls - n).toBe(1);
  });
});
