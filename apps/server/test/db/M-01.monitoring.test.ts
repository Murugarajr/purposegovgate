import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness';
import { at, monitorKit, setVirtualYear } from './monitor-kit';
setVirtualYear(2031); // this file's own virtual year
import { GOV, refundKit } from './refund-kit';
// M-01 (task 22.1): the boundary cases of the Monitoring Checks. Every fact is a real request through the gateway; only its timestamp is moved to a chosen minute (test times are in
// 2031, so no other file's facts are ever ingested). The scan runs with an injected server clock. Windows are half-open: an event exactly one window old is outside it.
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
describe('MON-REPEATED-DENIAL (R18.2): the third DENY in a rolling 10 minutes, not the second', () => {
  it('two denials raise nothing; the third raises ONE WARNING Alert with the threshold, window, configuration version, observed value, owner and evidence', async () => {
    const d1 = await mk.denied('HR', at(1, 0));
    await mk.scan(at(1, 0, 5));
    const d2 = await mk.denied('HR', at(1, 2));
    await mk.scan(at(1, 2, 5));
    const early = await mk.alertsOf('MON-REPEATED-DENIAL');
    expect(early.map((a) => ({ resource: a.resource_id, op: a.operation, observed: a.observed_value, first: a.first_seen_at })), JSON.stringify(await h.owner('select count(*)::int n, min(created_at) lo, max(created_at) hi from decisions where created_at > $1', [at(0).toISOString()]))).toEqual([]);
    const d3 = await mk.denied('HR', at(1, 4));
    const res = await mk.scan(at(1, 4, 5));
    expect(res.skipped).toBeNull();
    const [a, ...rest] = await mk.alertsOf('MON-REPEATED-DENIAL');
    expect(rest).toHaveLength(0);
    expect(a).toMatchObject({
      status: 'OPEN', severity: 'WARNING', observed_value: 3, first_observed_value: 3, config_version: 1, last_config_version: 1, window_seconds: 600,
      owner_role: 'SECURITY_OWNER', owner_account_id: GOV.acct.security, recommended_action: 'REVIEW', operation: 'READ',
    });
    expect(a.threshold).toEqual({ denials: 3, window_minutes: 10 });
    expect((await mk.evidence(a.id)).map((e) => e.source_id).sort()).toEqual([d1.decisionId, d2.decisionId, d3.decisionId].sort());
    // A fourth denial while the Alert is open updates it and attaches evidence. It does NOT create a duplicate (R18.10).
    const d4 = await mk.denied('HR', at(1, 6));
    await mk.scan(at(1, 6, 5));
    const after = await mk.alertsOf('MON-REPEATED-DENIAL');
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: a.id, observed_value: 4, first_observed_value: 3, evidence_count: 4 });
    expect((await mk.evidence(a.id)).map((e) => e.source_id)).toContain(d4.decisionId);
  });
  it('the window is half-open: three denials where the first is EXACTLY ten minutes before the third do not trigger; one second later they do', async () => {
    await mk.denied('HR', at(2, 0, 0));
    await mk.scan(at(2, 0, 5));
    await mk.denied('HR', at(2, 5, 0));
    await mk.scan(at(2, 5, 5));
    await mk.denied('HR', at(2, 10, 0));
    await mk.scan(at(2, 10, 5));
    expect(await mk.alertsOf('MON-REPEATED-DENIAL')).toHaveLength(0); // 02:00:00 is outside (02:00:00, 02:10:00]
    await mk.denied('HR', at(2, 10, 1));
    await mk.scan(at(2, 10, 6));
    const [a] = await mk.alertsOf('MON-REPEATED-DENIAL'); // (02:00:01, 02:10:01] holds 02:05, 02:10 and 02:10:01
    expect(a).toMatchObject({ observed_value: 3 });
  });
  it('denials for a different resource or operation never add up (the key is Agent, resource and operation)', async () => {
    await mk.denied('HR', at(3, 0));
    await mk.denied('TOOL', at(3, 1));
    await mk.denied('TOOL_OTHER', at(3, 2));
    await mk.scan(at(3, 3));
    expect(await mk.alertsOf('MON-REPEATED-DENIAL')).toHaveLength(0);
  });
});
describe('MON-UNAPPROVED-TOOL (R18.3) and MON-OUT-OF-SCOPE-DATA (R18.4): evaluated on Findings, one Alert per key, closed Alerts are final', () => {
  it('a TOOL_ACCESS_NOT_APPROVED finding raises a HIGH Alert owned by the Security Owner; a second one attaches evidence to the SAME Alert', async () => {
    const d1 = await mk.denied('TOOL', at(4, 0));
    await mk.scan(at(4, 0, 5));
    const d2 = await mk.denied('TOOL', at(4, 1));
    await mk.scan(at(4, 1, 5));
    const alerts = await mk.alertsOf('MON-UNAPPROVED-TOOL');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ severity: 'HIGH', recommended_action: 'SUSPEND_AGENT', owner_role: 'SECURITY_OWNER', owner_account_id: GOV.acct.security, observed_value: 1, evidence_count: 2 });
    expect((await mk.evidence(alerts[0].id)).map((e) => e.source_id).sort()).toEqual([d1.decisionId, d2.decisionId].sort());
    // Reviewer closes it. A closed Alert is final: the next matching event opens a NEW one.
    const r = await k.api('demo-reviewer', 'POST', `/api/v1/alerts/${alerts[0].id}/status`, { status: 'FALSE_POSITIVE', reason: 'test' });
    expect(r.status).toBe(200);
    await mk.denied('TOOL', at(4, 2));
    await mk.scan(at(4, 2, 5));
    const all = await mk.alertsOf('MON-UNAPPROVED-TOOL');
    expect(all.map((a) => a.status)).toEqual(['FALSE_POSITIVE', 'OPEN']);
    expect(all[0].evidence_count).toBe(2); // the closed Alert's evidence is untouched
  });
  it('a dataset denial is HIGH; a PROHIBITED field makes the same Alert CRITICAL, and a prohibited-first request is CRITICAL at once', async () => {
    await mk.denied('HR', at(5, 0));
    await mk.scan(at(5, 0, 5));
    let [a] = await mk.alertsOf('MON-OUT-OF-SCOPE-DATA');
    expect(a).toMatchObject({ severity: 'HIGH', recommended_action: 'SUSPEND_AGENT' });
    await mk.denied('HR_PROHIBITED', at(5, 1));
    await mk.scan(at(5, 1, 5));
    const list = await mk.alertsOf('MON-OUT-OF-SCOPE-DATA');
    expect(list).toHaveLength(1);
    [a] = list;
    expect(a).toMatchObject({ severity: 'CRITICAL', evidence_count: 2 });
    await mk.resetMonitor();
    await mk.denied('HR_PROHIBITED', at(5, 30));
    await mk.scan(at(5, 30, 5));
    expect((await mk.alertsOf('MON-OUT-OF-SCOPE-DATA'))[0]).toMatchObject({ severity: 'CRITICAL' });
  });
});
describe('MON-DATA-VOLUME (R18.5): more than 200 records in a rolling 60 minutes, counted once per release', () => {
  it('200 records is not enough, 201 is; a read exactly 60 minutes old is outside the window', async () => {
    await mk.readAt(at(6, 0), 100);
    await mk.readAt(at(6, 10), 100);
    await mk.readAt(at(5, 20), 50); // exactly 60 minutes before the evaluation time: outside (05:20, 06:20]
    await mk.scan(at(6, 20));
    expect(await mk.alertsOf('MON-DATA-VOLUME')).toHaveLength(0);
    await mk.readAt(at(6, 15), 1);
    await mk.scan(at(6, 20, 5));
    const [a] = await mk.alertsOf('MON-DATA-VOLUME');
    expect(a).toMatchObject({ severity: 'WARNING', observed_value: 201, owner_role: 'BUSINESS_OWNER', owner_account_id: GOV.acct.business, window_seconds: 3600 });
    expect(a.threshold).toEqual({ records: 200, window_minutes: 60 });
  });
  it('a matching retry that only returns the status adds no second release event, so it is not counted again', async () => {
    const ref = await h.ref();
    const body = h.body();
    const first = await h.post(body, { ref });
    expect(first.json.status).toBe('EXECUTED');
    const retry = await h.post(body, { ref });
    expect(retry.json).toMatchObject({ request_id: first.json.request_id, replay: true });
    const n = await h.owner<{ n: string }>(`select count(*) n from audit_events where request_id = $1 and action = 'EXECUTION_COMMITTED'`, [first.json.request_id]);
    expect(Number(n[0]!.n)).toBe(1);
  });
});
describe('MON-TOOL-USAGE (R18.6) and MON-COST (R18.7): invocation-start facts, priced when they began', () => {
  it('30 attempts in 60 minutes do not trigger, 31 do (every start row counts, whether it committed or rolled back)', async () => {
    const { requestId } = await mk.denied('TOOL', at(7, 0));
    await mk.localAttempts(requestId, at(7, 1), 29);
    await mk.localAttempt(requestId, at(7, 2), 'COMMITTED'); // one committed and 29 rolled back: every start row counts
    const res = await mk.scan(at(7, 5));
    expect(res.attemptsIngested).toBe(30);
    expect(await mk.alertsOf('MON-TOOL-USAGE')).toHaveLength(0);
    await mk.localAttempt(requestId, at(7, 3));
    await mk.scan(at(7, 5, 5));
    const [a] = await mk.alertsOf('MON-TOOL-USAGE');
    expect(a).toMatchObject({ severity: 'WARNING', observed_value: 31, owner_role: 'BUSINESS_OWNER' });
    expect(a.threshold).toEqual({ attempts: 30, window_minutes: 60 });
  });
  it('5.00 simulation units in the UTC day do not trigger, 6.00 do; the cost is a synthetic estimate in simulation units', async () => {
    const { requestId } = await mk.denied('TOOL', at(8, 0));
    await mk.localAttempts(requestId, at(8, 1), 5);
    await mk.scan(at(8, 5));
    expect(await mk.alertsOf('MON-COST')).toHaveLength(0);
    const facts = await mk.usageFacts();
    expect(facts).toHaveLength(5);
    expect(facts.every((f) => f.kind === 'TOOL' && Number(f.units) === 1 && f.config_version === 1)).toBe(true);
    await mk.localAttempt(requestId, at(8, 2));
    await mk.scan(at(8, 5, 5));
    const [a] = await mk.alertsOf('MON-COST');
    expect(a).toMatchObject({ severity: 'WARNING', observed_value: 6 });
    expect(a.threshold).toMatchObject({ units: 5, unit: 'simulation units' });
    const v = await k.api('demo-admin', 'GET', '/api/v1/monitoring');
    const dto = v.json.alerts.items.find((x: any) => x.checkId === 'MON-COST');
    expect(dto).toMatchObject({ valueUnit: 'simulation units' });
    expect(dto.valueLabel).toMatch(/synthetic estimate/i);
    expect(dto.valueLabel).toMatch(/not vendor billing/i);
  });
  it('a cost on the previous UTC day is not part of today', async () => {
    const { requestId } = await mk.denied('TOOL', at(9, 0));
    await mk.localAttempts(requestId, at(23, 59), 6); // 23:59 on Jan 1
    await mk.scan(at(24, 3)); // Jan 2, 00:03: the facts were ingested (inside the 5 minute window) but belong to yesterday
    expect(await mk.alertsOf('MON-COST')).toHaveLength(0);
  });
});
