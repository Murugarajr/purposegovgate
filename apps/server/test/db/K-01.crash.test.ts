import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';
import { TEST_DB_NAME } from './test-target';

let h: Harness;
let k: ReturnType<typeof refundKit>;
let child: ChildProcess | null = null;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
});
afterEach(async () => {
  // Never leave a child, a connection or a lock behind, even when an assertion failed.
  if (child && child.exitCode === null && !child.killed) child.kill('SIGKILL');
  child = null;
  await waitForBackendGone();
});
afterAll(async () => h.close());

async function backends(): Promise<{ state: string; query: string; pid: number }[]> {
  return h.owner(`select pid, state, query from pg_stat_activity where application_name = 'pgg-k01-child' and datname = current_database()`);
}
async function waitForBackendGone(timeoutMs = 6000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if ((await backends()).length === 0) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the child backend is still connected');
}

describe('K-01 the server dies before COMMIT', () => {
  it('a SIGKILL before COMMIT is forwarded leaves no row, no success evidence, the request AUTHORIZED, and a retry succeeds once', async () => {
    const a = await k.authorized();
    const env = {
      ...process.env,
      PGG_DB_NAME: TEST_DB_NAME,
      AGENT_INBOUND_KEY: h.secrets.agentInboundKey, DIGEST_KEY: h.secrets.digestKey, SESSION_SECRET: h.secrets.sessionSecret,
      REQUESTER_HANDLE_SECRET: h.secrets.handleSecret, PUBLIC_ORIGINS: 'http://localhost:4000', NODE_ENV: 'test',
      K01_INTEGRATION_ID: IDS.integration, K01_AGENT_ID: IDS.agent, K01_REF: a.ref, K01_REQUEST_ID: a.requestId,
    } as NodeJS.ProcessEnv;
    delete env.DATABASE_URL;
    const file = path.join(path.dirname(new URL(import.meta.url).pathname), 'child', 'k01-child.ts');
    child = spawn(process.execPath, ['--import', 'tsx', file], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout!.on('data', (d) => (out += d));
    child.stderr!.on('data', (d) => (err += d));

    const blocked = await new Promise<boolean>((resolve) => {
      const end = Date.now() + 20_000;
      const tick = () => (out.includes('BLOCKED_BEFORE_COMMIT') ? resolve(true) : Date.now() > end || child!.exitCode !== null ? resolve(false) : setTimeout(tick, 40));
      tick();
    });
    expect(blocked, `child did not reach the commit point: ${err.slice(0, 400)} ${out.slice(0, 300)}`).toBe(true);

    // PROOF that COMMIT was not forwarded: PostgreSQL still shows the child's transaction open, and the last statement it received is
    // the receipt insert, not a COMMIT. Nothing it wrote is visible to anyone else.
    const live = await backends();
    const open = live.find((b) => b.state === 'idle in transaction');
    expect(open, JSON.stringify(live)).toBeDefined();
    expect(open!.query).toMatch(/operation_receipts/i);
    expect(open!.query).not.toMatch(/^\s*commit/i);
    expect(await k.refundRows(a.requestId)).toBe(0);
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action in ('EXECUTION_INTENT','TOOL_CALL','EXECUTION_COMMITTED')`, [a.requestId])).toBe(0);
    expect(await k.count('select count(*) n from execution_attempts where request_id = $1', [a.requestId])).toBe(0);
    expect((await k.requestOf(a.requestId))!.status).toBe('AUTHORIZED');
    // While it is open the child still holds the request row, so a concurrent attempt cannot slip in a second effect.
    const concurrent = await k.execute(a.requestId, a.ref);
    expect(concurrent.status).toBe(409);
    expect(concurrent.json.error).toBe('ACTION_IN_PROGRESS');

    child.kill('SIGKILL');
    await waitForBackendGone(); // PostgreSQL noticed the dead connection and rolled the transaction back

    expect(await k.refundRows(a.requestId)).toBe(0);
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action in ('EXECUTION_INTENT','TOOL_CALL','EXECUTION_COMMITTED')`, [a.requestId])).toBe(0);
    expect((await k.requestOf(a.requestId))!.status).toBe('AUTHORIZED');
    expect((await k.approvalOf(a.requestId))!.status).toBe('APPROVED'); // not consumed

    const retry = await k.execute(a.requestId, a.ref); // the row lock died with the connection
    expect(retry.status).toBe(200);
    expect(retry.json).toMatchObject({ status: 'EXECUTED', replay: false });
    expect(await k.refundRows(a.requestId)).toBe(1);
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'EXECUTION_COMMITTED'`, [a.requestId])).toBe(1);
  }, 60_000);
});
