import { DEFAULT_MONITORING_CONFIG } from '@pgg/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness, IDS, type Harness } from './harness';
import { createFaultDb } from './faults';
import { at, monitorKit, setVirtualYear } from './monitor-kit';
setVirtualYear(2033); // this file's own virtual year
import { scanOnce } from '../../src/monitor/worker';
import { GOV, refundKit } from './refund-kit';
import { govKit } from './gov-kit';
import { dbUrl } from '../../src/config/db-urls';
import { TEST_DB_NAME } from './test-target';
// M-03 (tasks 22.1 and 22.2, D4, D5): the Administrator's monitoring configuration, the Alert status route, owner attribution, R27.8 (recommendations never act), and "not evaluated".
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
  const gk = govKit(h, k);
  await gk.resetBaseline();
  await h.close();
});
beforeEach(async () => {
  await mk.resetMonitor();
});
const view = async (who = 'demo-admin') => (await k.api(who, 'GET', '/api/v1/monitoring')).json;
const cfg = (mutate: (c: any) => void) => {
  const c = structuredClone(DEFAULT_MONITORING_CONFIG) as any;
  mutate(c);
  return c;
};
const edit = (who: string, body: unknown) => k.api(who, 'POST', '/api/v1/monitoring/config', body);
const counts = async () => ({
  decisions: (await h.owner<{ n: string }>('select count(*) n from decisions'))[0]!.n,
  approvals: (await h.owner<{ n: string }>('select count(*) n from approvals'))[0]!.n,
  permissions: (await h.owner<{ s: string }>(`select md5(string_agg(id::text || status || valid_until::text, ',' order by id)) s from permissions`))[0]!.s,
  governanceDoc: (await h.owner<{ n: string }>('select max(version)::text n from config_versions'))[0]!.n,
  suspensions: (await h.owner<{ n: string }>('select count(*) n from suspensions'))[0]!.n,
  agent: (await h.owner<{ status: string }>(`select status from agents where id = '${IDS.agent}'`))[0]!.status,
});
describe('monitoring configuration (D4): Administrator only, validated, versioned, audited, and it changes no governance state', () => {
  it('an Administrator changes a threshold: version 2 is recorded with an audit event naming the changed paths, and nothing governance-related moves', async () => {
    const v0 = await view();
    expect(v0.configVersion).toBe(1);
    expect(v0.editable.config).toEqual(DEFAULT_MONITORING_CONFIG);
    const before = await counts();
    const r = await edit('demo-admin', { reason: 'tighten the denial check', config: { base_version: 1, value: cfg((c) => (c.checks['MON-REPEATED-DENIAL'].threshold = 2)) } });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ config_version: 2, changed_paths: ['checks.MON-REPEATED-DENIAL.threshold'] });
    expect(await counts()).toEqual(before); // R18.14 and D4: no Decision, Approval, Permission, governance document or Suspension moved
    const ev = await h.owner<{ payload_summary: any }>(`select payload_summary from audit_events where action = 'MONITORING_CONFIG_CHANGED' order by seq desc limit 1`);
    expect(ev[0]!.payload_summary).toMatchObject({ from_version: 1, to_version: 2, changed_paths: ['checks.MON-REPEATED-DENIAL.threshold'], reason: 'tighten the denial check' });
    const v1 = await view();
    expect(v1.configVersion).toBe(2);
    const check = v1.checks.find((c: any) => c.id === 'MON-REPEATED-DENIAL');
    expect(check.threshold).toBe('2 or more denials'); // no longer the demonstration default, so no longer labelled as one
    expect(v0.checks.find((c: any) => c.id === 'MON-REPEATED-DENIAL').threshold).toMatch(/demonstration default/);
  });
  it('an Alert keeps the configuration version it recorded; a later Alert records the new one, and the new threshold applies', async () => {
    await mk.denied('HR', at(20, 0));
    await mk.denied('HR', at(20, 1));
    await mk.denied('HR', at(20, 2));
    await mk.scan(at(20, 3));
    const [first] = await mk.alertsOf('MON-REPEATED-DENIAL');
    expect(first).toMatchObject({ config_version: 1, last_config_version: 1 });
    const r = await edit('demo-admin', { reason: 'two is enough', config: { base_version: 1, value: cfg((c) => (c.checks['MON-REPEATED-DENIAL'].threshold = 2)) } });
    expect(r.status).toBe(200);
    // A new match attaches evidence to the open Alert: it records the new version as the latest one, and never rewrites the original.
    await mk.denied('HR', at(20, 5));
    await mk.scan(at(20, 6));
    const [after] = await mk.alertsOf('MON-REPEATED-DENIAL');
    expect(after).toMatchObject({ id: first.id, config_version: 1, last_config_version: 2, first_observed_value: 3 });
    expect(after.threshold).toEqual({ denials: 3, window_minutes: 10 }); // the threshold applied when it was created
    await mk.ownerTx(`update alerts set status = 'RESOLVED' where id = '${first.id}'`);
    await mk.resetMonitor(); // the version-2 row is removed by the reset, so put the edit back for the next assertion
    await edit('demo-admin', { reason: 'two is enough', config: { base_version: 1, value: cfg((c) => (c.checks['MON-REPEATED-DENIAL'].threshold = 2)) } });
    await mk.denied('HR', at(21, 0));
    await mk.denied('HR', at(21, 1));
    await mk.scan(at(21, 2));
    const [fresh] = await mk.alertsOf('MON-REPEATED-DENIAL');
    expect(fresh).toMatchObject({ config_version: 2, observed_value: 2 });
    expect(fresh.threshold).toEqual({ denials: 2, window_minutes: 10 });
  });
  it('refuses a Reviewer, an Auditor and a Business Owner (and records the refusal), a stale base, a document that does not validate, and an unchanged document', async () => {
    for (const who of ['demo-reviewer', 'demo-auditor', 'demo-business-owner', 'demo-requester']) {
      const r = await edit(who, { reason: 'x', config: { base_version: 1, value: cfg((c) => (c.checks['MON-COST'].threshold_units = 9)) } });
      expect(r.status, who).toBe(403);
    }
    expect(Number((await h.owner<{ n: string }>(`select count(*) n from audit_events where action = 'MONITORING_CONFIG_REJECTED'`))[0]!.n)).toBeGreaterThanOrEqual(4);
    expect((await view()).configVersion).toBe(1);
    const stale = await edit('demo-admin', { reason: 'x', config: { base_version: 7, value: cfg((c) => (c.checks['MON-COST'].threshold_units = 9)) } });
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({ error: 'CONFIG_VERSION_CONFLICT', current_version: 1 });
    const bad = await edit('demo-admin', { reason: 'x', config: { base_version: 1, value: cfg((c) => { c.checks['MON-COST'].threshold_units = -1; c.checks['MON-DATA-VOLUME'].window_minutes = 100000; c.costs.tool_invocation = 'free'; }) } });
    expect(bad.status).toBe(400);
    expect(bad.json.details.map((d: any) => d.field).sort()).toEqual(expect.arrayContaining(['config.value.checks.MON-COST.threshold_units', 'config.value.checks.MON-DATA-VOLUME.window_minutes', 'config.value.costs.tool_invocation']));
    const unknown = await edit('demo-admin', { reason: 'x', config: { base_version: 1, value: { ...cfg(() => {}), extra: 1 } } });
    expect(unknown.status).toBe(400);
    const crossField = await edit('demo-admin', { reason: 'x', config: { base_version: 1, value: cfg((c) => { c.checks['MON-OUTPUT-CHECK'].min_length = 5000; }) } });
    expect(crossField.status).toBe(400);
    const same = await edit('demo-admin', { reason: 'x', config: { base_version: 1, value: cfg(() => {}) } });
    expect(same.status).toBe(409);
    expect(same.json.error).toBe('NO_CHANGE');
    const none = await edit('demo-admin', { reason: 'x' });
    expect(none.status).toBe(400);
    expect((await view()).configVersion).toBe(1); // every refusal left it unchanged
  });
  it('a missing CSRF token or a foreign Origin is refused before anything is read', async () => {
    const body = { reason: 'x', config: { base_version: 1, value: cfg((c) => (c.checks['MON-COST'].threshold_units = 9)) } };
    expect((await k.api('demo-admin', 'POST', '/api/v1/monitoring/config', body, { csrf: false })).status).toBe(403);
    expect((await k.api('demo-admin', 'POST', '/api/v1/monitoring/config', body, { origin: 'http://evil.example' })).status).toBe(403);
    expect((await view()).configVersion).toBe(1);
  });
  it('the phrase list: trimmed, lower-cased and unique; a stale base is refused; an edit makes a new numbered version', async () => {
    const v0 = await view();
    expect(v0.phrases).toMatchObject({ version: 1, versionId: 'demo-phrases-v1', count: 3 });
    expect((await edit('demo-admin', { reason: 'x', phrases: { base_version: 1, value: [] } })).status).toBe(400);
    expect((await edit('demo-admin', { reason: 'x', phrases: { base_version: 1, value: ['Same', 'same'] } })).status).toBe(400);
    expect((await edit('demo-admin', { reason: 'x', phrases: { base_version: 3, value: ['a phrase'] } })).status).toBe(409);
    const r = await edit('demo-admin', { reason: 'add one', phrases: { base_version: 1, value: [...v0.phrases.entries, '  Funds Are On The Way  '] } });
    expect(r.status, r.text).toBe(200);
    expect(r.json.phrase_version_id).toBe('demo-phrases-v2');
    const v1 = await view();
    expect(v1.phrases).toMatchObject({ version: 2, versionId: 'demo-phrases-v2', count: 4 });
    expect(v1.phrases.entries).toContain('funds are on the way');
    const ev = await h.owner<{ payload_summary: any }>(`select payload_summary from audit_events where action = 'PHRASE_LIST_CHANGED' order by seq desc limit 1`);
    expect(ev[0]!.payload_summary).toMatchObject({ from_version: 'demo-phrases-v1', to_version: 'demo-phrases-v2', phrase_count: 4, added: 1, removed: 0 });
    expect(JSON.stringify(ev[0]!.payload_summary)).not.toContain('funds are on the way'); // counts only in the audit
  });
});
describe('Alert status (R18.12, R18.13): Reviewer or Administrator only, original evidence preserved, every change audited', () => {
  async function oneAlert() {
    await mk.denied('TOOL', at(22, 0));
    await mk.scan(at(22, 0, 5));
    const [a] = await mk.alertsOf('MON-UNAPPROVED-TOOL');
    return a;
  }
  const setStatus = (who: string, id: string, status: string, reason?: string) => k.api(who, 'POST', `/api/v1/alerts/${id}/status`, { status, ...(reason ? { reason } : {}) });
  it('a Reviewer walks an Alert through its statuses; each is a new audit event, and the evidence and the original values never change', async () => {
    const a = await oneAlert();
    const evBefore = await mk.evidence(a.id);
    for (const s of ['ACKNOWLEDGED', 'INVESTIGATING']) {
      const r = await setStatus('demo-reviewer', a.id, s, 'looking at it');
      expect(r.status, r.text).toBe(200);
    }
    const r = await setStatus('demo-admin', a.id, 'RESOLVED', 'handled');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: 'RESOLVED', previous_status: 'INVESTIGATING' });
    const events = await h.owner<{ payload_summary: any; actor_id: string }>(`select payload_summary, actor_id from audit_events where action = 'ALERT_STATUS_CHANGED' and resource_id = $1 order by seq`, [a.id]);
    expect(events.map((e) => `${e.payload_summary.from}>${e.payload_summary.to}`)).toEqual(['OPEN>ACKNOWLEDGED', 'ACKNOWLEDGED>INVESTIGATING', 'INVESTIGATING>RESOLVED']);
    const [after] = await mk.alertsOf('MON-UNAPPROVED-TOOL');
    expect(after).toMatchObject({ status: 'RESOLVED', first_observed_value: a.first_observed_value, config_version: a.config_version, severity: a.severity, evidence_count: a.evidence_count });
    expect(await mk.evidence(a.id)).toEqual(evBefore);
    // Closed is final; an unchanged status is refused.
    expect((await setStatus('demo-reviewer', a.id, 'INVESTIGATING')).status).toBe(409);
    expect((await setStatus('demo-reviewer', a.id, 'INVESTIGATING')).json.error).toBe('ALERT_CLOSED');
  });
  it('an Auditor, the alert owner, a Business Owner and a Requester cannot change a status (visibility is not authority), and the refusal is recorded', async () => {
    const a = await oneAlert();
    for (const who of ['demo-auditor', 'demo-security-owner', 'demo-business-owner', 'demo-requester']) {
      const r = await setStatus(who, a.id, 'ACKNOWLEDGED');
      expect(r.status, who).toBe(403);
      expect(r.json.error).toBe('ALERT_STATUS_NOT_AUTHORIZED');
    }
    expect((await mk.alertsOf('MON-UNAPPROVED-TOOL'))[0].status).toBe('OPEN');
    expect(Number((await h.owner<{ n: string }>(`select count(*) n from audit_events where action = 'ALERT_STATUS_REJECTED' and resource_id = $1`, [a.id]))[0]!.n)).toBe(4);
    expect((await setStatus('demo-reviewer', a.id, 'ACKNOWLEDGED')).status).toBe(200);
    expect((await setStatus('demo-reviewer', a.id, 'ACKNOWLEDGED')).json.error).toBe('ALERT_STATUS_UNCHANGED');
  });
  it('rejects an invalid status, an unknown Alert, a missing CSRF token, and tries to set OPEN or a free-form value', async () => {
    const a = await oneAlert();
    expect((await setStatus('demo-reviewer', a.id, 'OPEN')).status).toBe(400);
    expect((await setStatus('demo-reviewer', a.id, 'DELETED')).status).toBe(400);
    expect((await setStatus('demo-reviewer', '00000000-0000-4000-8000-00000000ffff', 'ACKNOWLEDGED')).status).toBe(404);
    expect((await k.api('demo-reviewer', 'POST', `/api/v1/alerts/${a.id}/status`, { status: 'ACKNOWLEDGED' }, { csrf: false })).status).toBe(403);
    expect((await mk.alertsOf('MON-UNAPPROVED-TOOL'))[0].status).toBe('OPEN');
  });
  it('the database refuses to change the original alert record, to reopen a closed alert, and to delete one, even for the application role', async () => {
    const a = await oneAlert();
    await expect(h.db.updateTable('alerts').set({ observed_value: 99 }).where('id', '=', a.id).execute()).resolves.toBeDefined(); // observed_value MAY follow later matches
    await expect(h.owner(`update alerts set threshold = '{}'::jsonb where id = $1`, [a.id])).rejects.toThrow(/original alert record/);
    await expect(h.owner(`update alerts set owner_role = 'LEGAL_OWNER' where id = $1`, [a.id])).rejects.toThrow(/original alert record/);
    await expect(h.owner(`delete from alerts where id = $1`, [a.id])).rejects.toThrow();
    await expect(h.owner(`delete from alert_evidence where alert_id = $1`, [a.id])).rejects.toThrow(/append-only/);
    await h.owner(`update alerts set status = 'RESOLVED' where id = $1`, [a.id]);
    await expect(h.owner(`update alerts set status = 'OPEN' where id = $1`, [a.id])).rejects.toThrow(/final/);
  });
});
describe('owner attribution (D5)', () => {
  it('the owner is the use case\'s owner for the default role, resolved when the Alert is created; a use case without that owner is shown as unassigned, never invented', async () => {
    await mk.ownerTx(`delete from use_case_owners where use_case_id = '${GOV.useCase}' and role = 'SECURITY_OWNER'`);
    try {
      await mk.denied('TOOL', at(23, 0));
      await mk.scan(at(23, 0, 5));
      const [a] = await mk.alertsOf('MON-UNAPPROVED-TOOL');
      expect(a).toMatchObject({ owner_role: 'SECURITY_OWNER', owner_account_id: null });
      const v = await view();
      const dto = v.alerts.items.find((x: any) => x.id === a.id);
      expect(dto.owner).toMatchObject({ role: 'SECURITY_OWNER', roleLabel: 'Security Owner', person: null, unassigned: true });
      // Reassigning an owner LATER does not rewrite the attribution recorded when the Alert was created.
      await mk.ownerTx(`insert into use_case_owners (use_case_id, role, account_id) values ('${GOV.useCase}', 'SECURITY_OWNER', '${GOV.acct.security}')`);
      expect((await mk.alertsOf('MON-UNAPPROVED-TOOL'))[0].owner_account_id).toBeNull();
    } finally {
      await mk.ownerTx(`insert into use_case_owners (use_case_id, role, account_id) select '${GOV.useCase}', 'SECURITY_OWNER', '${GOV.acct.security}' where not exists (select 1 from use_case_owners where use_case_id = '${GOV.useCase}' and role = 'SECURITY_OWNER')`);
    }
  });
});
describe('R27.8 (D5): a recommendation never acts; the controls call the existing S3 paths, which decide', () => {
  it('a CRITICAL Alert recommends suspension and suspends nothing; only an Administrator or the Security Owner can suspend, and an owner who cannot submits a request', async () => {
    const before = await counts();
    await mk.denied('HR_PROHIBITED', at(1, 0));
    await mk.scan(at(1, 0, 5));
    const [a] = await mk.alertsOf('MON-OUT-OF-SCOPE-DATA');
    expect(a).toMatchObject({ severity: 'CRITICAL', recommended_action: 'SUSPEND_AGENT' });
    expect(await counts()).toEqual({ ...before, decisions: String(Number(before.decisions) + 1) }); // the denial itself; the Alert changed nothing
    expect((await counts()).agent).toBe('ACTIVE');
    const v = await view('demo-security-owner');
    const dto = v.alerts.items.find((x: any) => x.id === a.id);
    expect(dto).toMatchObject({ recommendedAction: 'SUSPEND_AGENT' });
    expect(dto.recommendation).toMatch(/Nothing was suspended automatically/);
    const reason = 'recommended by the alert';
    // A Reviewer and an Auditor can SEE the Alert, and cannot suspend or request.
    for (const who of ['demo-reviewer', 'demo-auditor']) {
      expect((await k.gov(who, 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason })).status, who).toBe(403);
      expect((await k.gov(who, 'suspension-requests', { target_type: 'AGENT', agent_id: IDS.agent, reason })).status, who).toBe(403);
    }
    expect((await counts()).agent).toBe('ACTIVE');
    // The Business Owner submits a Suspension Request: no enforcement effect.
    const req = await k.gov('demo-business-owner', 'suspension-requests', { target_type: 'AGENT', agent_id: IDS.agent, reason });
    expect(req.status, req.text).toBeLessThan(300);
    expect((await counts()).agent).toBe('ACTIVE');
    // The Security Owner suspends through the existing path, and then it is enforced. (Resume afterwards: test cleanup through the real path.)
    const s = await k.gov('demo-security-owner', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason });
    expect(s.status, s.text).toBeLessThan(300);
    expect((await counts()).agent).toBe('SUSPENDED');
    const sid = (s.json as any).suspension_id as string;
    expect((await k.gov('demo-admin', `suspensions/${sid}/resume`, { reason: 'test cleanup' })).status).toBeLessThan(300);
    expect((await counts()).agent).toBe('ACTIVE');
    await h.owner(`update suspension_requests set status = 'WITHDRAWN' where status = 'OPEN'`); // test cleanup: the request this test submitted
  });
});
describe('not evaluated (R18.15, D7): never reported as passed or as zero', () => {
  it('a monitor that has not scanned recently shows every check as NOT EVALUATED, with the reason', async () => {
    await mk.scan(new Date()); // a real, recent scan
    const fresh = await view();
    expect(fresh.monitor.running).toBe(true);
    expect(fresh.checks.every((c: any) => c.evaluation.status === 'EVALUATED')).toBe(true);
    await mk.ownerTx(`update monitor_check_status set last_attempt_at = now() - interval '5 minutes'`);
    const stale = await view();
    expect(stale.monitor.running).toBe(false);
    expect(stale.checks.every((c: any) => c.evaluation.status === 'NOT_EVALUATED' && c.evaluation.reason === 'MONITOR_NOT_RUNNING')).toBe(true);
    expect(stale.monitor.note).toMatch(/not completed a scan recently/);
  });
  it('an unreadable input marks exactly its checks NOT EVALUATED with a stable reason code (no error text), the others stay evaluated, and nothing is alerted from it', async () => {
    const faultDb = createFaultDb(dbUrl('pgg_app', TEST_DB_NAME), { kind: 'failStatement', when: /draft_checks/i, code: '42P01', times: 1000 }, { max: 3 });
    try {
      const res = await scanOnce({ db: faultDb, clock: () => new Date() });
      expect(res.notEvaluated.map((n) => n.check).sort()).toEqual(['MON-OUTPUT-CHECK', 'MON-OUTPUT-DRIFT']);
      expect(res.notEvaluated.every((n) => /^[A-Z_]+$/.test(n.reason))).toBe(true);
    } finally {
      await faultDb.destroy();
    }
    const st = Object.fromEntries((await mk.status()).map((s) => [s.check_id, s]));
    expect(st['MON-OUTPUT-DRIFT']).toMatchObject({ status: 'NOT_EVALUATED', reason: 'INPUT_UNAVAILABLE' });
    expect(st['MON-OUTPUT-CHECK']).toMatchObject({ status: 'NOT_EVALUATED' });
    expect(st['MON-DATA-VOLUME']).toMatchObject({ status: 'EVALUATED' });
    const v = await view();
    expect(v.checks.find((c: any) => c.id === 'MON-OUTPUT-DRIFT').evaluation).toMatchObject({ status: 'NOT_EVALUATED', reason: 'INPUT_UNAVAILABLE' });
    expect(v.checks.find((c: any) => c.id === 'MON-DATA-VOLUME').evaluation.status).toBe('EVALUATED');
  });
  it('a configuration that no longer validates makes every check NOT EVALUATED (CONFIGURATION_INVALID), never silently the defaults', async () => {
    await mk.ownerTx(`insert into monitoring_config_versions (version, config, created_by, reason) values (2, '{"checks":{}}'::jsonb, 'test', 'corrupt')`);
    await expect(mk.scan(new Date())).rejects.toBeDefined();
    const st = await mk.status();
    expect(st).toHaveLength(8);
    expect(st.every((s) => s.status === 'NOT_EVALUATED' && s.reason === 'CONFIGURATION_INVALID')).toBe(true);
  });
  it('the empty Alert list says only that no configured check fired', async () => {
    const v = await view();
    expect(v.labels.emptyAlerts).toBe('No configured check has fired. This does not mean that no problems exist.');
    expect(v.labels.limitation).toMatch(/does not assess factual accuracy/);
    expect(v.labels.cost).toMatch(/synthetic estimate/);
    expect(v.labels.phraseCheck).toMatch(/heuristic review signal/);
    expect(v.labels.phraseCheck).toMatch(/false positives/);
    expect(JSON.stringify(v.checks)).not.toMatch(/detects all|prevents all|guarantee/i);
  });
});
