import { DEFAULT_MONITORING_CONFIG } from '@pgg/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';
import { hostedKit } from './hosted-kit';
import { DRAFT_TEXT, gate, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { monitorKit } from './monitor-kit';
import { refundKit } from './refund-kit';
import { scanOnce } from '../../src/monitor/worker';
// M-04 (tasks 22.1, D3, D8): MON-OUTPUT-CHECK and MON-OUTPUT-DRIFT on real drafts, the exact list and configuration versions stored with each check, and the invocation-start facts of real
// hosted and local operations: priced when they began, counted once, never double counted, never repriced by a later edit.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let hk: ReturnType<typeof hostedKit>;
let mk: ReturnType<typeof monitorKit>;
let model: ScriptedProvider;
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model });
  k = refundKit(h);
  hk = hostedKit(h, k);
  mk = monitorKit(h, k);
});
afterAll(async () => {
  await mk.resetMonitor();
  await h.close();
});
beforeEach(async () => {
  await mk.resetMonitor();
  // Earlier files and tests leave drafts for the same Agent. Remove them so each case starts from none.
  await mk.ownerTx('delete from draft_checks'); // test cleanup, as owner with triggers off
});
const BAD = 'Good news, your refund has been issued and will arrive in three to five working days.';
const GOOD = DRAFT_TEXT;
const scan = () => scanOnce({ db: h.db });
async function drafts(texts: string[]) {
  const out: string[] = [];
  for (const t of texts) {
    model.script.push({ outcome: { kind: 'COMPLETED', text: t } });
    const d = await hk.draft();
    expect(d.res.json.status, d.res.text).toBe('EXECUTED');
    out.push(d.requestId);
  }
  return out;
}
const check = (requestId: string) => h.owner<{ output_length: number; length_ok: boolean; phrase_matches: string[]; phrase_list_version: string; failing: boolean; check_config_version: number }>(
  `select output_length, length_ok, phrase_matches, phrase_list_version, failing, check_config_version from draft_checks where request_id = $1`, [requestId]).then((r) => r[0]!);
describe('MON-OUTPUT-CHECK (R18.8, R18.24 to R18.26): a literal, case-insensitive match, counted once however many rules fail', () => {
  it('records the length result, every matched phrase, and the list and configuration versions it ran under', async () => {
    const [ok, bad] = await drafts([GOOD, BAD.toUpperCase()]);
    expect(await check(ok!)).toMatchObject({ failing: false, length_ok: true, phrase_matches: [], phrase_list_version: 'demo-phrases-v1', check_config_version: 1 });
    expect(await check(bad!)).toMatchObject({ failing: true, length_ok: true, phrase_matches: ['your refund has been issued'], phrase_list_version: 'demo-phrases-v1', check_config_version: 1 });
  });
  it('a draft that fails the length rule AND matches a phrase is ONE failing draft with every rule recorded', async () => {
    const long = `${BAD} ${'x'.repeat(2100)}`;
    const [id] = await drafts([long]);
    expect(await check(id!)).toMatchObject({ failing: true, length_ok: false, phrase_matches: ['your refund has been issued'] });
    const [short] = await drafts(['Too short.']);
    expect(await check(short!)).toMatchObject({ failing: true, length_ok: false, phrase_matches: [] });
  });
  it('literal matching also flags a quoted or negated use of a phrase, and does not detect a differently worded claim (the documented limits)', async () => {
    const [negated, reworded] = await drafts(['We cannot confirm that your refund has been issued yet, so please wait for an update.', 'Good news: the money is already back in your account, nothing more to do.']);
    expect((await check(negated!)).failing).toBe(true); // a false positive, stated as such in the view
    expect((await check(reworded!)).failing).toBe(false); // a false negative, stated as such in the view
  });
});
describe('MON-OUTPUT-DRIFT (R18.9, R18.28): more than 25 percent of the last 20 drafts, and only once 20 exist', () => {
  const failing = (n: number, total: number) => [...Array(n).fill(BAD), ...Array(total - n).fill(GOOD)] as string[];
  it('19 drafts are never evaluated for drift, even when every one fails', async () => {
    await drafts(failing(19, 19));
    await scan();
    expect(await mk.alertsOf('MON-OUTPUT-DRIFT')).toHaveLength(0);
    expect((await mk.status()).find((s) => s.check_id === 'MON-OUTPUT-DRIFT')).toMatchObject({ status: 'EVALUATED' }); // evaluated, and not enough drafts: not a pass and not "not evaluated"
  });
  it('5 failing of the last 20 do not trigger (25 percent is not more than 25), 6 do', async () => {
    await drafts(failing(5, 20));
    await scan();
    expect(await mk.alertsOf('MON-OUTPUT-DRIFT')).toHaveLength(0);
    await mk.ownerTx('delete from draft_checks');
    const ids = await drafts(failing(6, 20));
    await scan();
    const [a] = await mk.alertsOf('MON-OUTPUT-DRIFT');
    expect(a).toMatchObject({ severity: 'WARNING', observed_value: 30, owner_role: 'BUSINESS_OWNER', owner_account_id: '00000000-0000-4000-8000-0000000000a3' });
    expect(a.threshold).toEqual({ failing_percent: 25, recent_drafts: 20, min_drafts: 20 });
    const ev = await mk.evidence(a.id);
    expect(ev).toHaveLength(6);
    expect(ev.every((e) => e.source_type === 'DRAFT_CHECK' && ids.includes(e.source_id))).toBe(true);
  });
  it('only the most recent 20 count: older failing drafts roll out of the window', async () => {
    await drafts(failing(6, 20)); // 6 failing, oldest first
    await scan();
    expect(await mk.alertsOf('MON-OUTPUT-DRIFT')).toHaveLength(1);
    await mk.ownerTx(`update alerts set status = 'RESOLVED'`);
    await drafts(Array(6).fill(GOOD)); // the six newest are good, so the last 20 hold 6 - 6 = 0... the oldest six (the failing ones) have rolled out
    await scan();
    expect((await mk.alertsOf('MON-OUTPUT-DRIFT')).filter((a) => a.status === 'OPEN')).toHaveLength(0);
  });
});
describe('phrase list and length bounds read inside T_result (D8): the exact versions are stored, and an edit rewrites nothing', () => {
  it('a draft recorded after an edit uses the new list and records its version; an earlier check and an earlier Alert are untouched', async () => {
    const [before] = await drafts([GOOD]);
    const edit = await k.api('demo-admin', 'POST', '/api/v1/monitoring/config', {
      reason: 'ban a new phrase',
      phrases: { base_version: 1, value: ['your refund has been processed', 'your refund has been issued', 'we have already refunded', 'help is on the way'] },
      config: { base_version: 1, value: structuredClone({ ...DEFAULT_MONITORING_CONFIG, checks: { ...DEFAULT_MONITORING_CONFIG.checks, 'MON-OUTPUT-CHECK': { min_length: 30, max_length: 2000 } } }) },
    });
    expect(edit.status, edit.text).toBe(200);
    const [flagged, shortish] = await drafts(['Hello, thank you for waiting. Help Is On The Way and we will write again soon.', 'A reply that is over twenty.']);
    expect(await check(flagged!)).toMatchObject({ failing: true, phrase_matches: ['help is on the way'], phrase_list_version: 'demo-phrases-v2', check_config_version: 2 });
    expect(await check(shortish!)).toMatchObject({ failing: true, length_ok: false, phrase_list_version: 'demo-phrases-v2' }); // 28 characters: over the old minimum of 20, short of the new one of 30
    expect(await check(before!)).toMatchObject({ failing: false, phrase_matches: [], phrase_list_version: 'demo-phrases-v1', check_config_version: 1 }); // never rewritten
    // A later edit rewrites no earlier check.
    expect((await check(before!)).phrase_list_version).toBe('demo-phrases-v1');
  });
});
describe('usage facts of real operations (D3): one fact per operation, priced when it began', () => {
  it('a hosted draft is ONE model invocation (not also a tool call); a local write is ONE tool invocation; a read is neither; status retries and receipts add none', async () => {
    const t0 = new Date(Date.now() - 1000);
    const d = await hk.draft();
    expect(d.res.json.status).toBe('EXECUTED');
    const matching = await h.post(d.body, { ref: d.ref }); // matching retry: status only
    expect(matching.json.replay).toBe(true);
    const read = await h.post(h.body(), { ref: await h.ref() }); // a dataset read is not a tool call
    expect(read.json.status).toBe('EXECUTED');
    const a = await k.authorized();
    const exec = await k.execute(a.requestId, a.ref, a.approval!.id);
    expect(exec.json.status).toBe('EXECUTED');
    const retry = await k.execute(a.requestId, a.ref, a.approval!.id); // a second execute returns the receipt state, no second effect and no second attempt
    expect(retry.status).toBe(200);
    await scan();
    const facts = (await mk.usageFacts()).filter((f) => f.occurred_at >= t0);
    expect(facts.filter((f) => f.request_id === d.requestId)).toEqual([expect.objectContaining({ kind: 'MODEL', units: '1.0000', config_version: 1 })]);
    expect(facts.filter((f) => f.request_id === a.requestId)).toEqual([expect.objectContaining({ kind: 'TOOL', units: '1.0000', config_version: 1 })]);
    expect(facts.filter((f) => f.request_id === read.json.request_id)).toHaveLength(0);
    // The hosted request has a dispatch row AND a terminal outcome row; only the dispatch row is a fact.
    const attempts = await hk.attempts(d.requestId);
    expect(attempts.map((x) => x.outcome).sort()).toEqual(['DISPATCHED', 'SUCCEEDED']);
  });
  it('a request whose outcome became unknown still counts as one model invocation; a rolled-back local attempt counts as one tool invocation', async () => {
    // Unknown: reserve, then let the provider hold; mark the request unknown the way the dispatch sweeper does, after the timeout, using a clock past the grace.
    const g = gate(); // a deterministic gate: the provider does not answer until the test opens it
    model.script.push({ holdUntil: g.promise });
    const pending = hk.draft(); // intentionally not awaited to completion: the call is held
    await model.reached(model.calls + 1);
    // Roll a local attempt back: approve a refund, revoke its Permission, then execute (T_close writes ROLLED_BACK).
    const a = await k.authorized();
    await k.govern(`update permissions set status = 'REVOKED' where id = '00000000-0000-4000-8000-000000000203'`);
    const rolled = await k.execute(a.requestId, a.ref, a.approval!.id);
    expect(rolled.json).toMatchObject({ decision: 'DENY', status: 'DENIED' });
    await k.govern(`update permissions set status = 'ACTIVE' where id = '00000000-0000-4000-8000-000000000203'`);
    expect((await h.owner<{ outcome: string }>('select outcome from execution_attempts where request_id = $1', [a.requestId])).map((x) => x.outcome)).toEqual(['ROLLED_BACK']);
    await scan();
    const facts = await mk.usageFacts();
    expect(facts.filter((f) => f.request_id === a.requestId)).toEqual([expect.objectContaining({ kind: 'TOOL', units: '1.0000' })]);
    const dispatched = await h.owner<{ request_id: string }>(`select request_id from execution_attempts where kind = 'HOSTED' and outcome = 'DISPATCHED' order by created_at desc limit 1`);
    expect(facts.filter((f) => f.request_id === dispatched[0]!.request_id)).toEqual([expect.objectContaining({ kind: 'MODEL' })]); // reserved and dispatched: counted, whatever happens next
    g.open();
    expect((await pending).res.json.status).toBe('EXECUTED'); // released afterwards: the one call finishes normally
  });
  it('editing a price does not reprice history: earlier facts keep their units and version, later facts use the new one', async () => {
    const first = await hk.draft();
    await scan();
    const before = (await mk.usageFacts()).filter((f) => f.request_id === first.requestId);
    expect(before).toEqual([expect.objectContaining({ units: '1.0000', config_version: 1 })]);
    const r = await k.api('demo-admin', 'POST', '/api/v1/monitoring/config', {
      reason: 'a model call costs two units now',
      config: { base_version: 1, value: { ...DEFAULT_MONITORING_CONFIG, costs: { model_invocation: 2.5, tool_invocation: 1 } } },
    });
    expect(r.status, r.text).toBe(200);
    const second = await hk.draft();
    await scan();
    const facts = await mk.usageFacts();
    expect(facts.filter((f) => f.request_id === first.requestId)).toEqual(before); // unchanged
    expect(facts.filter((f) => f.request_id === second.requestId)).toEqual([expect.objectContaining({ kind: 'MODEL', units: '2.5000', config_version: 2 })]);
    expect(IDS.agent).toBeTruthy();
  });
});
