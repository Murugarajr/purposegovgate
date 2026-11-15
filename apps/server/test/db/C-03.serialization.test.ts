import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { assertReadCommitted, withExecutionTx } from '../../src/db/tx';
import { scanOnce } from '../../src/monitor/worker';
import { createBarrierDb, type BarrierDb } from './barrier';
import { IDS, startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { TEST_DB_NAME, assertTestDatabaseName } from './test-target';

// C-03, C-03a, C-03b, C-03c, C-07 (governance half) and C-08, C-10 (task 14.1). Every governance mutation is the REAL HTTP endpoint;
// every execute is the REAL gateway route. The barrier is a test-only driver wrapper (barrier.ts) that pauses one governed
// transaction while it really holds its governance lock. Nothing in src/ was changed to make this possible.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let bdb: BarrierDb;
beforeAll(async () => {
  h = await startHarness({}, {}, { makeDb: (url) => (bdb = createBarrierDb(url)).db });
  k = refundKit(h);
  // Start from a quiet system: one suspend and resume closes every request left open by earlier test files.
  await suspend();
  await resumeOpen();
}, 120_000);
afterAll(async () => h.close());
afterEach(async () => {
  bdb.disarm();
  bdb.forceIsolation(null);
  await resumeOpen();
});

const suspend = () => k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'race test' });
async function resumeOpen() {
  for (const s of await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null')) {
    await k.gov('demo-admin', `suspensions/${s.suspension_id}/resume`, { reason: 'test cleanup' });
  }
}
const agentStatus = async () => (await h.owner<{ status: string }>('select status from agents where id = $1', [IDS.agent]))[0]!.status;
const waitShared = () => k.waitForLockWait(/pg_advisory_xact_lock_shared/);
const waitExclusive = () => k.waitForLockWait(/pg_advisory_xact_lock\(/);
const lockIndex = (stmts: string[]) => stmts.findIndex((s) => /pg_advisory_xact_lock/.test(s));

describe('C-03a: governance first (design 3.2.2 visibility rule)', () => {
  it('a suspension holds exclusive L1 at a barrier just before its commit; /execute starts and blocks on shared L1; after the commit the execute reads the suspension: DENIED AGENT_NOT_ACTIVE, approval INVALIDATED, no fixture row', async () => {
    const a = await k.authorized();
    const armed = bdb.arm({ kind: 'exclusive', before: 'commit' });
    const susp = suspend();
    await armed.waitReached();
    const exec = k.execute(a.requestId, a.ref);
    expect(await waitShared(), 'the execute must be waiting for L1').toBe(true);
    armed.release();
    const [s, e] = await Promise.all([susp, exec]);
    expect(s.status).toBe(200);
    expect(e.json).toMatchObject({ status: 'DENIED', primary_reason_code: 'AGENT_NOT_ACTIVE' });
    expect((await k.approvalOf(a.requestId))!.status).toBe('INVALIDATED');
    expect(await k.refundRows(a.requestId)).toBe(0);
  });
});

describe('C-03b: execution first', () => {
  it('/execute holds shared L1 just before its commit; the suspension blocks on exclusive L1; the execute commits, then the suspension: EXECUTED with approval CONSUMED, untouched by the suspension, which affects only other open requests', async () => {
    const a = await k.authorized();
    const other = await k.submit();
    const armed = bdb.arm({ kind: 'shared', before: 'commit', when: /refund_requests_demo/ });
    const exec = k.execute(a.requestId, a.ref);
    await armed.waitReached();
    const susp = suspend();
    expect(await waitExclusive(), 'the suspension must be waiting for L1').toBe(true);
    armed.release();
    const [e, s] = await Promise.all([exec, susp]);
    expect(e.json).toMatchObject({ status: 'EXECUTED', replay: false });
    expect(s.status).toBe(200);
    expect((await k.requestOf(a.requestId))!.status).toBe('EXECUTED');
    expect((await k.approvalOf(a.requestId))!.status).toBe('CONSUMED');
    expect(await k.refundRows(a.requestId)).toBe(1);
    expect(await k.requestOf(other.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'AGENT_NOT_ACTIVE' });
  });
});

describe('C-03: every step boundary of the execute path, and of the suspension path', () => {
  it('suspension started while an execute is paused at ANY of its statements (or before COMMIT): the execute always completes first, EXECUTED exactly once, and the suspension then succeeds', async () => {
    const warm = await k.authorized();
    expect((await k.execute(warm.requestId, warm.ref)).json.status).toBe('EXECUTED');
    const stmts = bdb.lastStatements('shared');
    const first = lockIndex(stmts) + 1;
    const points: (number | 'commit')[] = [...Array.from({ length: stmts.length - first }, (_, i) => first + i), 'commit'];
    expect(points.length).toBeGreaterThan(8);
    for (const p of points) {
      const a = await k.authorized();
      const armed = bdb.arm({ kind: 'shared', before: p, skip: 1 }); // skip T_start (S5 repair of D3): this test pauses the COMMIT-POINT transaction, as it always did
      const exec = k.execute(a.requestId, a.ref);
      await armed.waitReached();
      const susp = suspend();
      expect(await waitExclusive(), `at ${p}`).toBe(true);
      armed.release();
      const [e, s] = await Promise.all([exec, susp]);
      expect(e.json.status, `execute paused before ${p}`).toBe('EXECUTED');
      expect(s.status, `suspension after execute paused before ${p}`).toBe(200);
      expect(await k.refundRows(a.requestId), `at ${p}`).toBe(1);
      expect((await k.approvalOf(a.requestId))!.status).toBe('CONSUMED');
      await resumeOpen();
    }
  }, 180_000);

  it('S5 repair: a suspension that lands while T_start is paused settles the request first: the attempt applies nothing, and its start (recorded while the request was AUTHORIZED) is counted once with no terminal row', async () => {
    const a = await k.authorized();
    const armed = bdb.arm({ kind: 'shared', before: 'commit', when: /usage_starts/ }); // T_start, paused before its COMMIT (the commit transaction also reads usage_starts, but it comes later)
    const exec = k.execute(a.requestId, a.ref);
    await armed.waitReached();
    const susp = suspend();
    expect(await waitExclusive()).toBe(true);
    armed.release();
    const [e, s] = await Promise.all([exec, susp]);
    expect(s.status).toBe(200);
    // The suspension closes every open request of the Agent (it commits as soon as T_start releases the lock), so the commit transaction finds the request already DENIED and only reports it.
    expect(e.json).toMatchObject({ status: 'DENIED', primary_reason_code: 'AGENT_NOT_ACTIVE' });
    expect(await k.refundRows(a.requestId)).toBe(0);
    const starts = await h.owner<{ start_id: string }>('select start_id from usage_starts where request_id = $1', [a.requestId]);
    expect(starts, 'the attempt began: T_start committed while the request was AUTHORIZED').toHaveLength(1);
    expect(await h.owner('select attempt_id from execution_attempts where request_id = $1', [a.requestId]), 'it never reached a commit point, so no terminal row').toEqual([]);
    await scanOnce({ db: h.db });
    expect((await h.owner('select fact_id from usage_facts where request_id = $1', [a.requestId])).length, 'counted once; a documented limit of the start definition').toBe(1);
    await resumeOpen();
  });

  it('execute started while a suspension is paused at its first statements, its last statements, or before COMMIT: the execute always sees the suspension: DENIED AGENT_NOT_ACTIVE and no fixture row', async () => {
    expect((await suspend()).status).toBe(200);
    await resumeOpen();
    const stmts = bdb.lastStatements('exclusive');
    const first = lockIndex(stmts) + 1;
    // The statements between the first dozen and the last few repeat once per affected request, so those two ends and COMMIT cover the distinct steps.
    const idx = [...new Set([...Array.from({ length: Math.min(12, stmts.length - first) }, (_, i) => first + i), ...[4, 3, 2, 1].map((n) => stmts.length - n).filter((n) => n >= first)])];
    const points: (number | 'commit')[] = [...idx, 'commit'];
    for (const p of points) {
      const a = await k.authorized();
      const armed = bdb.arm({ kind: 'exclusive', before: p });
      const susp = suspend();
      await armed.waitReached();
      const exec = k.execute(a.requestId, a.ref);
      expect(await waitShared(), `at ${p}`).toBe(true);
      armed.release();
      const [s, e] = await Promise.all([susp, exec]);
      expect(s.status, `at ${p}`).toBe(200);
      expect(e.json, `execute behind a suspension paused before ${p}`).toMatchObject({ status: 'DENIED', primary_reason_code: 'AGENT_NOT_ACTIVE' });
      expect(await k.refundRows(a.requestId), `at ${p}`).toBe(0);
      await resumeOpen();
    }
  }, 180_000);
});

describe('C-03c: why READ COMMITTED is mandated', () => {
  it('the mechanism: a REPEATABLE READ snapshot fixed before a suspension commits still reads the agent as ACTIVE afterwards, while READ COMMITTED reads SUSPENDED', async () => {
    assertTestDatabaseName(TEST_DB_NAME);
    const c = new pg.Client({ connectionString: dbUrl('pgg_owner', TEST_DB_NAME) });
    await c.connect();
    try {
      await c.query('SET search_path TO pgg');
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await c.query('select 1'); // the snapshot is fixed here, before the suspension
      expect((await suspend()).status).toBe(200);
      expect((await c.query('select status from agents where id = $1', [IDS.agent])).rows[0].status).toBe('ACTIVE'); // stale
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      expect((await c.query('select status from agents where id = $1', [IDS.agent])).rows[0].status).toBe('SUSPENDED'); // fresh
      await c.query('ROLLBACK');
    } finally {
      await c.end();
    }
  });

  it('the startup assertion rejects non-READ COMMITTED governed transactions', async () => {
    await expect(assertReadCommitted(bdb.db)).resolves.toBeUndefined();
    bdb.forceIsolation('repeatable read');
    await expect(assertReadCommitted(bdb.db)).rejects.toThrow(/READ COMMITTED/);
  });

  it('C-03a re-run with every governed transaction forced to REPEATABLE READ (test-only) does NOT produce the correct fresh-state result, and still never produces an effect', async () => {
    const a = await k.authorized();
    bdb.forceIsolation('repeatable read');
    const armed = bdb.arm({ kind: 'exclusive', before: 'commit' });
    const susp = suspend();
    await armed.waitReached();
    const exec = k.execute(a.requestId, a.ref);
    expect(await waitShared()).toBe(true);
    armed.release();
    const [s, e] = await Promise.all([susp, exec]);
    expect(s.status).toBe(200);
    // Correct (READ COMMITTED, C-03a) is: 200 DENIED AGENT_NOT_ACTIVE. Under REPEATABLE READ the stale snapshot makes the execute fail or disagree.
    expect(e.status === 200 && e.json?.status === 'DENIED' && e.json?.primary_reason_code === 'AGENT_NOT_ACTIVE').toBe(false);
    expect(await k.refundRows(a.requestId)).toBe(0);
  });
});

describe('C-07 (governance half) and C-08', () => {
  const rawApp = async () => {
    assertTestDatabaseName(TEST_DB_NAME);
    const c = new pg.Client({ connectionString: dbUrl('pgg_app', TEST_DB_NAME) });
    c.on('error', () => {}); // the server terminates a stalled session on purpose
    await c.connect();
    await c.query('SET search_path TO pgg');
    return c;
  };

  it('C-07: when L1 is not granted within the bound, the mutation is rejected with HTTP 503 GOVERNANCE_LOCK_TIMEOUT, retry guidance, and nothing at all changed', async () => {
    const stalled = await rawApp();
    await stalled.query('BEGIN');
    await stalled.query('select pg_advisory_xact_lock_shared(5201)');
    try {
      const auditBefore = Number((await h.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n);
      const t0 = Date.now();
      const r = await suspend();
      expect(r.status).toBe(503);
      expect(r.json.error).toBe('GOVERNANCE_LOCK_TIMEOUT');
      expect(r.json.explanation).toMatch(/NOT made|not made/);
      expect(r.headers['retry-after']).toBe('1');
      expect(Date.now() - t0).toBeGreaterThanOrEqual(4500);
      expect(await agentStatus()).toBe('ACTIVE');
      expect((await h.owner<{ n: string }>('select count(*) n from suspensions where resumed_at is null'))[0]!.n).toBe('0');
      expect(Number((await h.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n)).toBe(auditBefore);
    } finally {
      await stalled.query('ROLLBACK').catch(() => {});
      await stalled.end().catch(() => {});
    }
    expect((await suspend()).status).toBe(200); // the retry succeeds once L1 is free
  }, 60_000);

  it('C-07: a row lock (L2) held too long is a different failure: GOVERNANCE_BUSY, never reported as an L1 timeout, state unchanged', async () => {
    const open = await k.submit();
    const hold = await k.holdRequestRow(open.requestId);
    try {
      const r = await suspend();
      expect(r.status).toBe(503);
      expect(r.json.error).toBe('GOVERNANCE_BUSY');
      expect(await agentStatus()).toBe('ACTIVE');
      expect((await k.requestOf(open.requestId))!.status).toBe('AWAITING_APPROVAL');
    } finally {
      await hold.release();
    }
    expect((await suspend()).status).toBe(200);
  }, 60_000);

  it('C-08: a governed transaction left idle holding shared L1 is terminated by idle_in_transaction_session_timeout after about 10 s, its writes roll back, and the mutation that was waiting succeeds on retry', async () => {
    const stalled = await rawApp();
    await stalled.query('BEGIN');
    await stalled.query('select pg_advisory_xact_lock_shared(5201)');
    await stalled.query(`insert into audit_events (event_id, actor_id, actor_type, action, resource_type, resource_id, payload_summary) values (gen_random_uuid(), 'stalled', 'SYSTEM', 'STALLED_TX_PROBE', 'TEST', 'x', '{}')`);
    const t0 = Date.now();
    const first = await suspend(); // waits for L1 and gives up at 5 s: the stall is still within its 10 s
    expect(first.json.error).toBe('GOVERNANCE_LOCK_TIMEOUT');
    await new Promise((r) => setTimeout(r, Math.max(0, 11_500 - (Date.now() - t0))));
    const retry = await suspend();
    expect(retry.status).toBe(200);
    expect((await h.owner<{ n: string }>(`select count(*) n from audit_events where action = 'STALLED_TX_PROBE'`))[0]!.n).toBe('0'); // rolled back
    await stalled.end().catch(() => {});
  }, 60_000);
});

describe('C-10: the protocol guard', () => {
  it('a governance-table write attempted by application code under SHARED L1 is rejected by the exclusive-L1 trigger', async () => {
    await expect(
      withExecutionTx(h.db, 'intake', (trx) => trx.updateTable('agents').set({ status: 'SUSPENDED' }).where('id', '=', IDS.agent).execute()),
    ).rejects.toMatchObject({ code: 'PGG02' });
    expect(await agentStatus()).toBe('ACTIVE');
    expect(GOV.useCase).toBeTruthy();
  });
});
