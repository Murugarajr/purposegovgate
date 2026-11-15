import { describe, expect, it } from 'vitest';
import {
  ALERTING_CHECK_IDS, CHECK_IDS, CHECK_LIMITATION, DEFAULT_MONITORING_CONFIG, EMPTY_ALERTS_TEXT, LIMITATIONS, MonitoringConfigBodySchema, MonitoringConfigSchema, OWNER_ROLE_BY_CHECK, PHRASE_CHECK_NOTE,
  PhraseListSchema, SYNTHETIC_COST_LABEL, checkDraft, describeChecks, driftOutcome, latestWindowHit, monitoringConfigProblems, phraseVersionId, recommendationText, unitCost, utcDayStart,
} from '../src';
// M-01 (pure part), R18: the window and drift arithmetic, the configuration schema, and the wording. The boundary cases against a real database are in apps/server/test/db/M-01.*.
const MIN = 60_000;
const items = (...minutes: number[]) => minutes.map((m, i) => ({ id: `e${i}`, at: m * MIN }));
describe('latestWindowHit: the third event in a rolling window, half-open', () => {
  it('2 events do not hit a threshold of 3; the third does', () => {
    expect(latestWindowHit(items(0, 1), 10 * MIN, 3)).toBeNull();
    expect(latestWindowHit(items(0, 1, 2), 10 * MIN, 3)).toMatchObject({ count: 3, endId: 'e2' });
  });
  it('an event exactly one window old is OUTSIDE the window (end - W, end]; one millisecond newer is inside', () => {
    expect(latestWindowHit(items(0, 5, 10), 10 * MIN, 3)).toBeNull();
    expect(latestWindowHit([{ id: 'a', at: 2 }, { id: 'b', at: 5 * MIN }, { id: 'c', at: 10 * MIN + 1 }], 10 * MIN, 3)).toMatchObject({ count: 3 });
  });
  it('depends only on the times: the order the events arrive in (a late commit) changes nothing', () => {
    const a = latestWindowHit([{ id: 'x', at: 3 * MIN }, { id: 'y', at: 1 * MIN }, { id: 'z', at: 2 * MIN }], 10 * MIN, 3);
    const b = latestWindowHit([{ id: 'y', at: 1 * MIN }, { id: 'z', at: 2 * MIN }, { id: 'x', at: 3 * MIN }], 10 * MIN, 3);
    expect(a).toEqual(b);
    expect(a?.members.map((m) => m.id)).toEqual(['y', 'z', 'x']);
  });
  it('picks the latest qualifying window and reports its members oldest first', () => {
    const hit = latestWindowHit(items(0, 1, 2, 30, 31, 32, 33), 10 * MIN, 3)!;
    expect(hit.endId).toBe('e6');
    expect(hit.count).toBe(4);
    expect(hit.members.map((m) => m.id)).toEqual(['e3', 'e4', 'e5', 'e6']);
    expect(latestWindowHit([], 10 * MIN, 3)).toBeNull();
  });
});
describe('driftOutcome (R18.9): more than 25 percent of the last 20, and only once 20 exist', () => {
  const cfg = { min_drafts: 20, recent_drafts: 20, failing_percent: 25 };
  const drafts = (failing: number, total: number) => [...Array(failing).fill(true), ...Array(total - failing).fill(false)] as boolean[];
  it('6 of 20 trigger, 5 of 20 do not (the figures of R18.9)', () => {
    expect(driftOutcome(drafts(6, 20), cfg)).toMatchObject({ evaluated: true, failing: 6, considered: 20, hit: true });
    expect(driftOutcome(drafts(5, 20), cfg)).toMatchObject({ evaluated: true, failing: 5, hit: false });
  });
  it('19 drafts are never evaluated, even if every one fails; 20 are', () => {
    expect(driftOutcome(drafts(19, 19), cfg)).toMatchObject({ evaluated: false, hit: false });
    expect(driftOutcome(drafts(20, 20), cfg)).toMatchObject({ evaluated: true, hit: true });
  });
  it('only the most recent N count: older failures roll out (the list is newest first)', () => {
    const newestFirst = [...Array(20).fill(false), ...Array(10).fill(true)] as boolean[];
    expect(driftOutcome(newestFirst, cfg)).toMatchObject({ failing: 0, considered: 20, hit: false });
  });
});
describe('the configuration', () => {
  it('the defaults validate, are the demonstration values of R18, and are what migration 0007 stores as version 1', () => {
    const c = MonitoringConfigSchema.parse(DEFAULT_MONITORING_CONFIG);
    expect(c.checks['MON-REPEATED-DENIAL']).toMatchObject({ threshold: 3, window_minutes: 10, severity: 'WARNING' });
    expect(c.checks['MON-UNAPPROVED-TOOL'].severity).toBe('HIGH');
    expect(c.checks['MON-OUT-OF-SCOPE-DATA']).toMatchObject({ severity: 'HIGH', prohibited_field_severity: 'CRITICAL' });
    expect(c.checks['MON-DATA-VOLUME']).toMatchObject({ threshold: 200, window_minutes: 60 });
    expect(c.checks['MON-TOOL-USAGE']).toMatchObject({ threshold: 30, window_minutes: 60 });
    expect(c.checks['MON-COST'].threshold_units).toBe(5);
    expect(c.checks['MON-OUTPUT-CHECK']).toEqual({ min_length: 20, max_length: 2000 });
    expect(c.checks['MON-OUTPUT-DRIFT']).toMatchObject({ min_drafts: 20, recent_drafts: 20, failing_percent: 25, severity: 'WARNING' });
    expect(c.costs).toEqual({ model_invocation: 1, tool_invocation: 1 });
    expect(monitoringConfigProblems(c)).toEqual([]);
  });
  it('rejects unknown fields, out-of-range values, a window longer than a day, and inconsistent bounds', () => {
    const bad = (mutate: (c: any) => void) => { const c = structuredClone(DEFAULT_MONITORING_CONFIG) as any; mutate(c); return MonitoringConfigSchema.safeParse(c).success; };
    expect(bad((c) => (c.extra = 1))).toBe(false);
    expect(bad((c) => (c.checks['MON-COST'].extra = 1))).toBe(false);
    expect(bad((c) => (c.checks['MON-REPEATED-DENIAL'].threshold = 1))).toBe(false); // "repeated" needs at least two
    expect(bad((c) => (c.checks['MON-DATA-VOLUME'].window_minutes = 1441))).toBe(false);
    expect(bad((c) => (c.checks['MON-COST'].threshold_units = -1))).toBe(false);
    expect(bad((c) => (c.costs.model_invocation = -0.01))).toBe(false);
    expect(bad((c) => (c.costs.tool_invocation = 1001))).toBe(false);
    expect(bad((c) => (c.checks['MON-UNAPPROVED-TOOL'].severity = 'SEVERE'))).toBe(false);
    expect(bad((c) => (c.checks['MON-UNAPPROVED-TOOL'].recommended_action = 'DELETE_AGENT'))).toBe(false);
    expect(bad((c) => delete c.costs)).toBe(false);
    const c = structuredClone(DEFAULT_MONITORING_CONFIG);
    c.checks['MON-OUTPUT-CHECK'].min_length = 3000;
    c.checks['MON-OUTPUT-DRIFT'].min_drafts = 50;
    expect(monitoringConfigProblems(c).map((p) => p.field)).toEqual(['checks.MON-OUTPUT-CHECK.min_length', 'checks.MON-OUTPUT-DRIFT.min_drafts']);
  });
  it('the phrase list is lower-cased, trimmed, non-empty, unique and bounded', () => {
    expect(PhraseListSchema.parse(['  Your Refund Has Been ISSUED  ', 'we have already refunded'])).toEqual(['your refund has been issued', 'we have already refunded']);
    for (const bad of [[], [''], ['   '], ['A', 'a'], Array(51).fill(0).map((_, i) => `p${i}`), ['x'.repeat(201)]]) expect(PhraseListSchema.safeParse(bad).success, JSON.stringify(bad).slice(0, 40)).toBe(false);
    expect(phraseVersionId(1)).toBe('demo-phrases-v1');
    expect(phraseVersionId(7)).toBe('demo-phrases-v7');
  });
  it('the edit body needs a reason and a change to the configuration, the phrase list, or both, each with the version it was based on', () => {
    expect(MonitoringConfigBodySchema.safeParse({ reason: 'x' }).success).toBe(false);
    expect(MonitoringConfigBodySchema.safeParse({ reason: '', config: { base_version: 1, value: {} } }).success).toBe(false);
    expect(MonitoringConfigBodySchema.safeParse({ reason: 'x', config: { base_version: 0, value: {} } }).success).toBe(false);
    expect(MonitoringConfigBodySchema.safeParse({ reason: 'x', phrases: { base_version: 1, value: ['a'] }, extra: 1 }).success).toBe(false);
    expect(MonitoringConfigBodySchema.safeParse({ reason: 'x', phrases: { base_version: 1, value: ['a'] } }).success).toBe(true);
  });
});
describe('prices, days, owners, wording', () => {
  it('a model invocation and a tool invocation are priced separately, from the configuration given', () => {
    expect(unitCost('MODEL', { costs: { model_invocation: 2.5, tool_invocation: 1 } })).toBe(2.5);
    expect(unitCost('TOOL', { costs: { model_invocation: 2.5, tool_invocation: 0.25 } })).toBe(0.25);
  });
  it('the UTC day starts at midnight UTC whatever the zone of the process', () => {
    expect(utcDayStart(new Date('2031-01-01T23:59:59.999Z')).toISOString()).toBe('2031-01-01T00:00:00.000Z');
    expect(utcDayStart(new Date('2031-01-02T00:00:00.000Z')).toISOString()).toBe('2031-01-02T00:00:00.000Z');
  });
  it('every alerting check has a default owner role: Security Owner for access, data and denials; Business Owner for volume, cost, usage and draft quality (D5)', () => {
    expect(ALERTING_CHECK_IDS).toHaveLength(7);
    expect(ALERTING_CHECK_IDS.every((id) => id in OWNER_ROLE_BY_CHECK)).toBe(true);
    expect(OWNER_ROLE_BY_CHECK).toEqual({
      'MON-REPEATED-DENIAL': 'SECURITY_OWNER', 'MON-UNAPPROVED-TOOL': 'SECURITY_OWNER', 'MON-OUT-OF-SCOPE-DATA': 'SECURITY_OWNER',
      'MON-DATA-VOLUME': 'BUSINESS_OWNER', 'MON-TOOL-USAGE': 'BUSINESS_OWNER', 'MON-COST': 'BUSINESS_OWNER', 'MON-OUTPUT-DRIFT': 'BUSINESS_OWNER',
    });
  });
  it('each check shows its ID, inputs, threshold, window and the limitation; a default is labelled as one, an edited value is not; nothing claims to detect everything', () => {
    const d = describeChecks(DEFAULT_MONITORING_CONFIG);
    expect(d.map((c) => c.id)).toEqual([...CHECK_IDS]);
    for (const c of d) {
      expect(c.inputs.length).toBeGreaterThan(10);
      expect(c.window.length).toBeGreaterThan(0);
      expect(c.limitation).toBe(CHECK_LIMITATION);
    }
    expect(d.find((c) => c.id === 'MON-REPEATED-DENIAL')!.threshold).toBe('3 or more denials (demonstration default)');
    const edited = structuredClone(DEFAULT_MONITORING_CONFIG);
    edited.checks['MON-REPEATED-DENIAL'].threshold = 4;
    expect(describeChecks(edited).find((c) => c.id === 'MON-REPEATED-DENIAL')!.threshold).toBe('4 or more denials');
    expect(d.find((c) => c.id === 'MON-COST')!.inputs).toContain(SYNTHETIC_COST_LABEL);
    for (const text of [CHECK_LIMITATION, PHRASE_CHECK_NOTE, EMPTY_ALERTS_TEXT, SYNTHETIC_COST_LABEL, recommendationText('SUSPEND_AGENT'), recommendationText('REVIEW'), ...LIMITATIONS.map((l) => l.text)]) {
      expect(text).not.toMatch(/detects all|prevents all|guarantee/i);
    }
    expect(CHECK_LIMITATION).toMatch(/does not assess factual accuracy and does not detect hallucinations or drift in general/);
    expect(PHRASE_CHECK_NOTE).toMatch(/heuristic review signal/);
    expect(PHRASE_CHECK_NOTE).toMatch(/quoted or negated uses of a phrase, such as "we cannot confirm that your refund has been issued", as false positives/);
    expect(EMPTY_ALERTS_TEXT).toBe('No configured check has fired. This does not mean that no problems exist.');
    expect(recommendationText('SUSPEND_AGENT')).toMatch(/Nothing was suspended automatically/);
  });
  it('the Limitations view lists every R25.4 statement', () => {
    const t = LIMITATIONS.map((l) => l.text).join('\n');
    for (const needle of ['internal governance classifications', 'Recorded Inventory', 'Monitoring Checks in Requirement 18', 'not tamper-proof', 'not enforced', 'Supported Integration', "System's own database",
      'at most one application-initiated dispatch', 'cannot recall inputs', 'can go unrecorded', 'per authenticated account', 'cannot be recalled', 'does not prove that the client received it']) expect(t, needle).toContain(needle);
    expect(new Set(LIMITATIONS.map((l) => l.id)).size).toBe(LIMITATIONS.length);
  });
});
describe('checkDraft with the active list and bounds (D8)', () => {
  it('uses the list and bounds it is given, and records the version it ran under; the defaults are unchanged', () => {
    const r = checkDraft('Hello there, FUNDS are on the WAY to you today.', { phrases: ['funds are on the way'], phraseListVersion: 'demo-phrases-v2', minLength: 20, maxLength: 2000 });
    expect(r).toMatchObject({ failing: true, phraseMatches: ['funds are on the way'], phraseListVersion: 'demo-phrases-v2', lengthOk: true });
    expect(checkDraft('Hello there, FUNDS are on the WAY to you today.')).toMatchObject({ failing: false, phraseListVersion: 'demo-phrases-v1' });
    expect(checkDraft('x'.repeat(25), { minLength: 30 })).toMatchObject({ lengthOk: false, failing: true });
    expect(checkDraft('Quoted: "your refund has been issued" is not claimed by us, so please wait.')).toMatchObject({ failing: true }); // a documented false positive
    // A draft that fails the length rule AND matches two phrases is still one failing draft.
    const both = checkDraft(`short your refund has been issued and your refund has been processed ${'x'.repeat(2100)}`);
    expect(both).toMatchObject({ failing: true, lengthOk: false });
    expect(both.phraseMatches).toHaveLength(2);
  });
});
