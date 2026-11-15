import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DISPATCH_GRACE_MS, sweepDispatchOnce } from '../../src/execute/dispatch-sweeper';
import { IDS, startHarness, type Harness } from './harness';
import { hostedKit } from './hosted-kit';
import { scriptedProvider, startProviderServer, type ProviderServer, type ScriptedProvider } from './model-fakes';
import { refundKit } from './refund-kit';
import { TEST_DB_NAME } from './test-target';
// K-03 (task 18.1, TC-021) and K-05 (approved at the S4 preflight): the server process is KILLED (SIGKILL) at a named point of a hosted request.
//  K-03: after the reservation COMMIT, before anything is sent.   K-05: after the provider answered, before the result is recorded.
// In both cases the request stays DISPATCHED, the sweeper marks it OUTCOME_UNKNOWN, and the provider is NEVER called again. The provider here is a
// real local HTTP server that counts every request, whichever process made it.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let hk: ReturnType<typeof hostedKit>;
let model: ScriptedProvider;
let provider: ProviderServer;
let child: ChildProcess | null = null;
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model });
  k = refundKit(h);
  hk = hostedKit(h, k);
  provider = await startProviderServer();
}, 120_000);
afterEach(() => {
  if (child && child.exitCode === null && !child.killed) child.kill('SIGKILL');
  child = null;
});
afterAll(async () => { await provider.close(); await h.close(); });
async function runChildUntil(point: 'BEFORE_DISPATCH' | 'AFTER_RESPONSE', signal: string) {
  const ref = await h.ref();
  const body = hk.draftBody({ idempotency_key: k.newKey() });
  const env = {
    ...process.env, PGG_DB_NAME: TEST_DB_NAME, NODE_ENV: 'test',
    AGENT_INBOUND_KEY: h.secrets.agentInboundKey, DIGEST_KEY: h.secrets.digestKey, SESSION_SECRET: h.secrets.sessionSecret, REQUESTER_HANDLE_SECRET: h.secrets.handleSecret, PUBLIC_ORIGINS: 'http://localhost:4000',
    K03_POINT: point, K03_PROVIDER_URL: provider.url, K03_INTEGRATION_ID: IDS.integration, K03_AGENT_ID: IDS.agent, K03_REF: ref, K03_BODY: JSON.stringify(body),
  } as NodeJS.ProcessEnv;
  delete env.DATABASE_URL;
  const file = path.join(path.dirname(new URL(import.meta.url).pathname), 'child', 'k03-child.ts');
  child = spawn(process.execPath, ['--import', 'tsx', file], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout!.on('data', (d) => (out += d));
  child.stderr!.on('data', (d) => (err += d));
  const reached = await new Promise<boolean>((resolve) => {
    const end = Date.now() + 25_000;
    const tick = () => (out.includes(signal) ? resolve(true) : Date.now() > end || child!.exitCode !== null ? resolve(false) : setTimeout(tick, 40));
    tick();
  });
  expect(reached, `child did not reach ${signal}: ${err.slice(0, 400)} ${out.slice(0, 300)}`).toBe(true);
  const row = (await h.owner<{ id: string }>('select id from action_requests where idempotency_key = $1', [body.idempotency_key as string]))[0]!;
  return { id: row.id, body, ref };
}
async function afterKill(id: string, body: Record<string, unknown>, expectedProviderCalls: number) {
  child!.kill('SIGKILL');
  await new Promise<void>((r) => child!.once('exit', () => r()));
  // The process is gone, but the committed reservation is durable and visible: DISPATCHED, with its dispatch attempt and lease.
  expect(await hk.request(id)).toMatchObject({ status: 'DISPATCHED', action_class: 'HOSTED' });
  expect((await hk.attempts(id)).map((a) => a.outcome)).toEqual(['DISPATCHED']);
  expect(await hk.output(id)).toBeUndefined();
  expect(await hk.unresolvedTxns()).toEqual([]); // no transaction was left open: none spanned the provider call
  expect(provider.requests).toHaveLength(expectedProviderCalls);
  // In flight is reported honestly before the grace, and a retry dispatches nothing.
  const retry = await h.post(body, { ref: await h.ref() });
  expect(retry.json).toMatchObject({ request_id: id, status: 'DISPATCHED', hosted_state: 'in_flight', replay: true });
  expect((await k.execute(id, await h.ref())).json.output).toBeUndefined();
  expect(provider.requests).toHaveLength(expectedProviderCalls);
  // The dispatch sweeper resolves it, and still never calls the provider.
  const dispatchedAt = new Date((await hk.request(id)).dispatched_at!).getTime();
  const swept = await sweepDispatchOnce({ db: h.db, modelTimeoutMs: h.config.modelTimeoutMs, clock: () => new Date(dispatchedAt + h.config.modelTimeoutMs + DISPATCH_GRACE_MS + 1) });
  expect(swept.marked).toBeGreaterThanOrEqual(1);
  expect(await hk.request(id)).toMatchObject({ status: 'OUTCOME_UNKNOWN' });
  expect((await hk.attempts(id)).map((a) => a.outcome).sort()).toEqual(['DISPATCHED', 'UNKNOWN']);
  const after = await h.post(body, { ref: await h.ref() });
  expect(after.json).toMatchObject({ status: 'OUTCOME_UNKNOWN', hosted_state: 'outcome_unknown' });
  expect((await hk.gwRelease(id, await h.ref())).json).toMatchObject({ release: 'NOT_AVAILABLE' });
  expect(provider.requests).toHaveLength(expectedProviderCalls); // zero further provider calls, ever (R32.8)
  expect(model.calls).toBe(0); // and the parent server's own provider was never used either
}
describe('K-03: killed after the reservation, before dispatch', () => {
  it('the request stays DISPATCHED, nothing was sent, the sweeper marks OUTCOME_UNKNOWN, and there are zero provider calls afterwards', async () => {
    const { id, body } = await runChildUntil('BEFORE_DISPATCH', 'RESERVED_BEFORE_DISPATCH');
    await afterKill(id, body, 0);
  }, 60_000);
});
describe('K-05: killed after the provider answered, before the result is recorded', () => {
  it('the answer is lost and never fabricated: DISPATCHED, then OUTCOME_UNKNOWN with no output; exactly ONE provider call was ever made', async () => {
    const { id, body } = await runChildUntil('AFTER_RESPONSE', 'RESPONDED_BEFORE_RECORD');
    await afterKill(id, body, 1);
  }, 60_000);
});
