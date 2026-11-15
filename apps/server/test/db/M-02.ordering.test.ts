import { uuidv7 } from '@pgg/core';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { startMonitor } from '../../src/monitor/worker';
import { startHarness, type Harness } from './harness';
import { at, monitorKit, setVirtualYear } from './monitor-kit';
setVirtualYear(2032); // this file's own virtual year
import { refundKit } from './refund-kit';
import { TEST_DB_NAME, assertTestDatabaseName } from './test-target';
// M-02 (task 22.1, D7): the monitor and the ordering of commits. Audit `seq` and commit order differ, and a fact can commit AFTER a scan that its timestamp predates. The monitor must
// still count every fact exactly once, with no Alert missed or duplicated, across restarts, repeated scans and several worker instances.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let mk: ReturnType<typeof monitorKit>;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
  mk = monitorKit(h, k);
});
afterAll(async () => {
  await mk.resetMonitor();
  await h.close();
});
beforeEach(async () => {
  await mk.resetMonitor();
});
const processed = (type = 'DECISION') => h.owner<{ source_id: string }>(`select source_id from monitor_processed where source_type = $1 order by source_id`, [type]);
/** An owner connection with a transaction held open: the "late" writer whose COMMIT comes after another scan. */
async function lateWriter() {
  assertTestDatabaseName(TEST_DB_NAME);
  const c = new pg.Client({ connectionString: dbUrl('pgg_owner', TEST_DB_NAME) });
  await c.connect();
  await c.query('SET search_path TO pgg');
  await c.query('BEGIN');
  return { c, commit: async () => { await c.query('COMMIT'); await c.end(); }, rollback: async () => { await c.query('ROLLBACK').catch(() => {}); await c.end().catch(() => {}); } };
}
describe('M-02: a transaction that commits after a scan, with an OLDER timestamp, is neither missed nor counted twice', () => {
  it('two denials are seen, a third that began earlier commits after the scan: the next scan counts it and raises ONE Alert with three evidence rows', async () => {
    const d1 = await mk.denied('HR', at(10, 0));
    const d3 = await mk.denied('HR', at(10, 3));
    // A third denial record whose transaction BEGAN at 10:01 (so its timestamp is 10:01) but has not committed yet.
    const late = await lateWriter();
    const lateId = uuidv7();
    await late.c.query(
      `insert into decisions (id, request_id, kind, decision, primary_code, findings, applicable_rule_set, policy_version, decided_by, created_at)
       select $1, request_id, 'REEVAL_COMMIT', 'DENY', 'DATASET_ACCESS_NOT_APPROVED', '[]', '[]', policy_version, 'POLICY_ENGINE', $2 from decisions where id = $3`,
      [lateId, at(10, 1).toISOString(), d1.decisionId],
    );
    try {
      await mk.scan(at(10, 4)); // sees two denials only
      expect(await mk.alertsOf('MON-REPEATED-DENIAL')).toHaveLength(0);
      expect((await processed()).map((r) => r.source_id).sort()).toEqual([d1.decisionId, d3.decisionId].sort());
    } catch (err) {
      await late.rollback();
      throw err;
    }
    await late.commit(); // the late transaction commits now, after the scan that its timestamp predates
    const second = await mk.scan(at(10, 4, 10));
    expect(second.decisionsIngested).toBe(1); // exactly the late one
    const alerts = await mk.alertsOf('MON-REPEATED-DENIAL');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ observed_value: 3, evidence_count: 3 });
    expect((await mk.evidence(alerts[0].id)).map((e) => e.source_id).sort()).toEqual([d1.decisionId, lateId, d3.decisionId].sort());
    // Each decision is claimed exactly once.
    const rows = (await processed()).map((r) => r.source_id);
    expect(new Set(rows).size).toBe(rows.length);
    expect(rows).toHaveLength(3);
  });
  it('the same for an invocation-start fact: a late-committing attempt inside the window is priced and counted once the next scan sees it', async () => {
    const { requestId } = await mk.denied('TOOL', at(11, 0));
    await mk.localAttempts(requestId, at(11, 1), 30);
    const late = await lateWriter();
    const lateAttempt = uuidv7();
    await late.c.query(`insert into execution_attempts (attempt_id, request_id, kind, outcome, created_at) values ($1, $2, 'LOCAL', 'ROLLED_BACK', $3)`, [lateAttempt, requestId, at(11, 1, 40).toISOString()]);
    try {
      await mk.scan(at(11, 3));
      expect(await mk.alertsOf('MON-TOOL-USAGE')).toHaveLength(0); // 30 attempts
    } catch (err) {
      await late.rollback();
      throw err;
    }
    await late.commit();
    await mk.scan(at(11, 3, 10));
    const [a] = await mk.alertsOf('MON-TOOL-USAGE');
    expect(a).toMatchObject({ observed_value: 31 });
    expect((await mk.usageFacts()).filter((f) => f.fact_id === lateAttempt)).toHaveLength(1);
  });
});
describe('M-02: a scan evaluates only what was stamped at or before its own time', () => {
  it('facts stamped LATER than the scan clock are neither ingested nor counted in its windows; the scan that reaches them does', async () => {
    for (const m of [0, 1, 2]) await mk.denied('HR', at(20, m)); // three denials at 20:00, 20:01 and 20:02
    const early = await mk.scan(at(19, 0)); // a scan an hour BEFORE them
    expect(early.decisionsIngested).toBe(0);
    expect(await mk.alertsOf('MON-REPEATED-DENIAL')).toHaveLength(0); // a window that ends in the future is not this scan's to raise
    expect(await processed()).toHaveLength(0);
    const later = await mk.scan(at(20, 3));
    expect(later.decisionsIngested).toBe(3);
    expect(await mk.alertsOf('MON-REPEATED-DENIAL')).toHaveLength(1);
  });
});
describe('M-02: duplicate scans, several worker instances, restart', () => {
  it('scanning the same facts again changes nothing: no new Alert, no new evidence, no second claim', async () => {
    const ds = [await mk.denied('HR', at(12, 0)), await mk.denied('HR', at(12, 1)), await mk.denied('HR', at(12, 2))];
    const first = await mk.scan(at(12, 3));
    expect(first.decisionsIngested).toBe(3);
    const before = await mk.alertsOf('MON-REPEATED-DENIAL');
    const evBefore = (await mk.evidence(before[0].id)).length;
    const again = await mk.scan(at(12, 3));
    expect(again.decisionsIngested).toBe(0);
    expect(again.alertsCreated).toBe(0);
    const after = await mk.alertsOf('MON-REPEATED-DENIAL');
    expect(after).toHaveLength(1);
    expect(after[0].evidence_count).toBe(before[0].evidence_count);
    expect((await mk.evidence(after[0].id)).length).toBe(evBefore);
    expect(await processed()).toHaveLength(ds.length);
  });
  it('three worker instances scanning at once claim every fact exactly once and create exactly one Alert', async () => {
    for (let i = 0; i < 4; i += 1) await mk.denied('HR', at(13, i));
    const results = await Promise.all([0, 1, 2].map(() => mk.scan(at(13, 4))));
    expect(results.every((r) => r.skipped === null && r.notEvaluated.length === 0), JSON.stringify(results)).toBe(true);
    expect(results.reduce((n, r) => n + r.decisionsIngested, 0)).toBe(4); // each decision claimed by exactly one instance
    expect(await processed()).toHaveLength(4);
    const alerts = await mk.alertsOf('MON-REPEATED-DENIAL');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].evidence_count).toBe(4);
    expect(await mk.alertsOf('MON-OUT-OF-SCOPE-DATA')).toHaveLength(1);
  });
  it('after a restart the scan resumes from the last completed scan, so a fact older than five minutes that nobody scanned is still ingested', async () => {
    await mk.scan(at(14, 0)); // the monitor ran, then stopped
    const state = await h.owner<{ last_scan_at: Date }>('select last_scan_at from monitor_state');
    expect(state[0]!.last_scan_at.toISOString()).toBe(at(14, 0).toISOString());
    const { decisionId } = await mk.denied('TOOL', at(14, 30)); // while it was down
    const res = await mk.scan(at(14, 42)); // twelve minutes later: outside the plain five minute window
    expect(res.decisionsIngested).toBe(1);
    expect((await processed()).map((r) => r.source_id)).toContain(decisionId);
    expect(await mk.alertsOf('MON-UNAPPROVED-TOOL')).toHaveLength(1);
  });
  it('a first scan with no stored progress covers only the last five minutes, and a stop longer than 24 hours is recorded as a gap, not silently skipped', async () => {
    await mk.denied('TOOL', at(15, 0));
    const res = await mk.scan(at(15, 30)); // no state: only the last five minutes
    expect(res.decisionsIngested).toBe(0);
    await mk.resetMonitor();
    const stoppedAt = new Date(at(0).getTime() - 36 * 3600_000); // the monitor last completed a scan 36 hours before this one
    await h.owner(`insert into monitor_state (singleton, last_scan_at) values (true, $1)`, [stoppedAt.toISOString()]);
    await mk.scan(at(16, 0));
    const s = await h.owner<{ gap_from: Date; gap_to: Date }>('select gap_from, gap_to from monitor_state');
    expect(s[0]!.gap_from.toISOString()).toBe(stoppedAt.toISOString());
    expect(s[0]!.gap_to.toISOString()).toBe(new Date(at(16, 0).getTime() - 24 * 3600_000).toISOString());
    const v = await k.api('demo-admin', 'GET', '/api/v1/monitoring');
    expect(v.json.monitor.gap).toMatchObject({ from: stoppedAt.toISOString() });
  });
});
describe('M-02: the loop', () => {
  it('startMonitor runs without any callback, never overlaps itself, and stop() waits for a running scan then starts no more', async () => {
    const monitor = startMonitor({ db: h.db }, { intervalMs: 20 }); // real server time, so successive scans leave different timestamps
    // The work happens with no onScan/onError callback supplied (the S3 bootstrap bug). Wait for the first scan to leave its mark.
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && (await h.owner<{ n: string }>('select count(*) n from monitor_check_status'))[0]!.n === '0') await new Promise((r) => setTimeout(r, 25));
    expect(Number((await h.owner<{ n: string }>('select count(*) n from monitor_check_status'))[0]!.n)).toBe(8);
    await monitor.stop();
    await monitor.stop(); // safe twice
    const afterStop = (await h.owner<{ last_attempt_at: Date }>('select max(last_attempt_at) as last_attempt_at from monitor_check_status'))[0]!.last_attempt_at;
    await new Promise((r) => setTimeout(r, 120));
    const later = (await h.owner<{ last_attempt_at: Date }>('select max(last_attempt_at) as last_attempt_at from monitor_check_status'))[0]!.last_attempt_at;
    expect(later.toISOString()).toBe(afterStop.toISOString());
  });
});
