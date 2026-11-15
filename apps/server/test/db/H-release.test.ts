import { evaluate as realEvaluate, uuidv7 } from '@pgg/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { govKit } from './gov-kit';
import { IDS, startHarness, type Harness } from './harness';
import { hostedKit } from './hosted-kit';
import { DRAFT_TEXT, gate, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { refundKit } from './refund-kit';
// Tasks 18.2 and 18.3: H-05, H-06, H-08, H-11, H-12, H-13, H-14 and S-03. Every governance change is the real endpoint, every release the real
// route. The provider is a scripted test double with a deterministic gate; failures are injected through the evaluator seam, the database
// privileges, a held row lock, or the driver wrapper. There are no timers.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
let hk: ReturnType<typeof hostedKit>;
let model: ScriptedProvider;
const failEval = { count: 0 };
const evaluateSeam: typeof realEvaluate = (...a) => {
  if (failEval.count > 0) {
    failEval.count -= 1;
    throw new Error('policy engine exploded (test injection)');
  }
  return realEvaluate(...a);
};
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model, evaluate: evaluateSeam });
  k = refundKit(h);
  g = govKit(h, k);
  hk = hostedKit(h, k);
}, 120_000);
afterAll(async () => {
  await g.resetBaseline();
  await h.close();
});
afterEach(async () => {
  failEval.count = 0;
  await g.resetBaseline();
  for (const s of await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null')) await k.gov('demo-admin', `suspensions/${s.suspension_id}/resume`, { reason: 'test cleanup' });
});
const sha = (id: string) => hk.output(id).then((o) => o?.output_sha256);
/**
 * A hosted draft whose original-call release did NOT complete: the provider call is held at a gate, a policy-engine exception is armed while it
 * is held, and the gate is then opened. The result is stored (RESULT_RECORDED) and still pending its first release.
 */
async function pendingDraft(opts: { whileHeld?: () => Promise<void> } = {}) {
  const hold = gate();
  model.script.push({ holdUntil: hold.promise });
  const calls = model.calls;
  const call = hk.draft();
  await model.reached(calls + 1); // the provider call is in flight: the reservation committed first
  if (opts.whileHeld) await opts.whileHeld();
  else failEval.count = 1; // the NEXT policy evaluation (the first release's recheck) throws
  hold.open();
  const d = await call;
  failEval.count = 0;
  return d;
}

describe('H-05: a lost output response, then repeated retrieval', () => {
  it('the first release commits and its response is lost; two more /release calls return the SAME bytes, each with its own Re-evaluation Record and audit event, and the provider is called once', async () => {
    const d = await pendingDraft();
    expect(d.res.json).toMatchObject({ status: 'RESULT_RECORDED', release: 'NOT_COMPLETED', hosted_state: 'completed_pending_release' });
    expect(d.res.json.output).toBeUndefined();
    const calls = model.calls;
    const one = await hk.gwRelease(d.requestId, d.ref); // this response is "lost": only the committed state matters below
    expect(one.status).toBe(200);
    expect((await hk.request(d.requestId)).status).toBe('EXECUTED');
    const two = await hk.gwRelease(d.requestId, await h.ref());
    const three = await hk.gwRelease(d.requestId, await h.ref());
    for (const r of [one, two, three]) {
      expect(r.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
      expect(r.json.output.text).toBe(DRAFT_TEXT);
      expect(r.json.output.sha256).toBe(await sha(d.requestId));
      expect(r.headers['cache-control']).toContain('no-store');
      expect(r.headers.pragma).toBe('no-cache');
    }
    expect(model.calls).toBe(calls); // retrieval never reaches the provider (R32.14)
    expect((await hk.reevals(d.requestId)).filter((x) => x.decision === 'ALLOW')).toHaveLength(3); // the failed original attempt rolled back; each of these three has its own record
    const rel = await hk.releases(d.requestId);
    expect(rel.map((x) => x.decision)).toEqual(['RELEASED', 'RELEASED', 'RELEASED']);
    expect(rel.map((x) => x.payload_summary.first_release)).toEqual([true, false, false]);
    expect(new Set(rel.map((x) => x.payload_summary.release_attempt_id)).size).toBe(3);
    expect(JSON.stringify(rel)).not.toContain(DRAFT_TEXT);
    expect(rel[0]!.payload_summary.output_sha256).toBe(await sha(d.requestId));
    expect(await hk.actions(d.requestId)).not.toContain('OUTPUT_RELEASE_RECEIVED'); // no event claims the client received it (R32.17)
    expect(JSON.stringify(await h.owner('select payload_summary from audit_events where request_id = $1', [d.requestId]))).not.toMatch(/received by|client received|delivered/i);
  });
  it('the requester\'s own preview route returns the same bytes, and a stranger gets the same not-found as for a missing request', async () => {
    const d = await hk.draft();
    const mine = await hk.uiRelease('demo-requester', d.requestId);
    expect(mine.status).toBe(200);
    expect(mine.json.output.text).toBe(DRAFT_TEXT);
    expect(mine.headers['cache-control']).toContain('no-store');
    expect(mine.headers.pragma).toBe('no-cache');
    for (const who of ['demo-business-owner', 'demo-admin', 'demo-reviewer']) expect((await hk.uiRelease(who, d.requestId)).status, who).toBe(404);
    expect((await hk.uiRelease('demo-requester', uuidv7())).status).toBe(404);
    expect((await k.api('demo-requester', 'POST', `/api/v1/requests/${d.requestId}/release`, {}, { csrf: false })).status).toBe(403); // CSRF is required
    expect((await k.api('demo-requester', 'POST', `/api/v1/requests/${d.requestId}/release`, {}, { origin: 'http://evil.example' })).status).toBe(403);
  });
});

describe('H-06 and S-03: after a successful release, a denial withholds ONE attempt', () => {
  it('H-06: revoking the Permission withholds the output for that attempt only, with the primary code, status stays EXECUTED, and no output bytes appear', async () => {
    const d = await hk.draft();
    expect((await hk.gwRelease(d.requestId, d.ref)).json.release).toBe('RELEASED');
    expect((await k.gov('demo-admin', 'permissions/revoke', { permission_id: '00000000-0000-4000-8000-000000000204', reason: 'H-06' })).status).toBe(200);
    const w = await hk.gwRelease(d.requestId, await h.ref());
    expect(w.json).toMatchObject({ status: 'EXECUTED', release: 'WITHHELD', primary_reason_code: 'TOOL_ACCESS_NOT_APPROVED' });
    expect(w.json.output).toBeUndefined();
    expect(w.text).not.toContain(DRAFT_TEXT);
    expect((await hk.request(d.requestId)).status).toBe('EXECUTED');
  });
  it('H-06: suspending the agent withholds one attempt, and resuming lets the SAME stored bytes come back (H-12)', async () => {
    const d = await hk.draft();
    const sha0 = (await hk.gwRelease(d.requestId, d.ref)).json.output.sha256;
    expect((await k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'H-06' })).status).toBe(200);
    const w = await hk.gwRelease(d.requestId, await h.ref());
    expect(w.json).toMatchObject({ status: 'EXECUTED', release: 'WITHHELD', primary_reason_code: 'AGENT_NOT_ACTIVE' });
    expect(w.json.output).toBeUndefined();
    const s = (await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null'))[0]!;
    expect((await k.gov('demo-admin', `suspensions/${s.suspension_id}/resume`, { reason: 'H-12 restored' })).status).toBe(200);
    const back = await hk.gwRelease(d.requestId, await h.ref());
    expect(back.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
    expect(back.json.output).toEqual({ text: DRAFT_TEXT, sha256: sha0 });
    expect((await hk.releases(d.requestId)).map((x) => x.decision)).toEqual(['RELEASED', 'RELEASED', 'WITHHELD', 'RELEASED']);
  });
  it('H-12: with a revoked Permission replaced by a NEW one, the same bytes are returned (a revoked Permission itself is never reinstated)', async () => {
    const d = await hk.draft();
    const sha0 = (await hk.gwRelease(d.requestId, d.ref)).json.output.sha256;
    await k.gov('demo-admin', 'permissions/revoke', { permission_id: '00000000-0000-4000-8000-000000000204', reason: 'H-12' });
    expect((await hk.gwRelease(d.requestId, await h.ref())).json.release).toBe('WITHHELD');
    const replaced = await g.apply((doc) => {
      const old = doc.permissions.find((p: any) => p.id === '00000000-0000-4000-8000-000000000204');
      doc.permissions.push({ ...old, id: '00000000-0000-4000-8000-0000000002ff', status: 'ACTIVE' });
    }, { bumpPolicy: true });
    expect(replaced.status).toBe(200);
    const back = await hk.gwRelease(d.requestId, await h.ref());
    expect(back.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
    expect(back.json.output.sha256).toBe(sha0);
    await h.owner(`select pg_advisory_xact_lock(5201); update permissions set status = 'REVOKED' where id = '00000000-0000-4000-8000-0000000002ff'`).catch(() => undefined);
  });
  it('S-03: the agent is suspended while the provider call is in flight: the dispatch is not recalled, and the FIRST release withholds the output permanently (R27.18, R32.10)', async () => {
    const d = await pendingDraft({
      whileHeld: async () => { expect((await k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'S-03' })).status).toBe(200); },
    });
    expect(d.res.json).toMatchObject({ status: 'OUTPUT_WITHHELD', release: 'WITHHELD', primary_reason_code: 'AGENT_NOT_ACTIVE', hosted_state: 'withheld' });
    expect(d.res.json.output).toBeUndefined();
    expect(await hk.request(d.requestId)).toMatchObject({ status: 'OUTPUT_WITHHELD', primary_reason_code: 'AGENT_NOT_ACTIVE' });
    expect((await hk.attempts(d.requestId)).map((a) => a.outcome).sort()).toEqual(['DISPATCHED', 'SUCCEEDED']); // the call was made and its result recorded
    expect((await hk.output(d.requestId))!.output).toBe(DRAFT_TEXT); // stored, but never releasable
  });
});

describe('H-11: a confirmed denial on the FIRST release is permanent', () => {
  it('suspended after RESULT_RECORDED, the first /release is OUTPUT_WITHHELD with AGENT_NOT_ACTIVE and no output; after resume a later /release still returns no output', async () => {
    const d = await pendingDraft();
    expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED');
    expect((await k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'H-11' })).status).toBe(200);
    expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED'); // the suspension leaves a stored result alone (R27.18)
    const w = await hk.gwRelease(d.requestId, d.ref);
    expect(w.json).toMatchObject({ status: 'OUTPUT_WITHHELD', release: 'WITHHELD', primary_reason_code: 'AGENT_NOT_ACTIVE' });
    expect(w.json.output).toBeUndefined();
    const s = (await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null'))[0]!;
    await k.gov('demo-admin', `suspensions/${s.suspension_id}/resume`, { reason: 'H-11 resumed' });
    const later = await hk.gwRelease(d.requestId, await h.ref());
    expect(later.json).toMatchObject({ status: 'OUTPUT_WITHHELD', release: 'NOT_AVAILABLE' });
    expect(later.json.output).toBeUndefined();
    expect(later.text).not.toContain(DRAFT_TEXT);
    expect(await hk.request(d.requestId)).toMatchObject({ status: 'OUTPUT_WITHHELD', primary_reason_code: 'AGENT_NOT_ACTIVE' });
  });
});

describe('H-13: infrastructure failure at the first release is never a confirmed denial', () => {
  const injections: { name: string; arm: () => Promise<() => Promise<void>>; code: string }[] = [
    { name: 'a policy-engine exception', arm: async () => { failEval.count = 1; return async () => { failEval.count = 0; }; }, code: 'POLICY_EVALUATION_FAILED' },
    {
      name: 'an audit-insert failure',
      arm: async () => { await h.owner('REVOKE INSERT ON audit_events FROM pgg_app'); return async () => { await h.owner('GRANT INSERT ON audit_events TO pgg_app'); }; },
      code: 'AUDIT_WRITE_FAILED',
    },
    {
      name: 'a lock timeout (the request row is held elsewhere)',
      arm: async () => undefined as never,
      code: 'busy',
    },
  ];
  it.each(injections.slice(0, 2).map((i) => [i.name, i] as const))('%s: Response-Only Result, status RESULT_RECORDED, no output, no OUTPUT_WITHHELD; a later authorized release succeeds', async (_n, inj) => {
    const d = await pendingDraft();
    const before = await hk.releases(d.requestId);
    const undo = await inj.arm();
    let r;
    try {
      r = await hk.gwRelease(d.requestId, d.ref);
    } finally {
      await undo();
    }
    expect(r.status).toBe(503);
    expect(r.json.error).toBe(inj.code);
    expect(r.json.output).toBeUndefined();
    expect(r.text).not.toContain(DRAFT_TEXT);
    expect(await hk.request(d.requestId)).toMatchObject({ status: 'RESULT_RECORDED', primary_reason_code: null });
    expect(await hk.releases(d.requestId)).toHaveLength(before.length); // the whole attempt rolled back
    const ok = await hk.gwRelease(d.requestId, await h.ref());
    expect(ok.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
    expect(ok.json.output.text).toBe(DRAFT_TEXT);
  });
  it('a lock timeout (the request row is held by another transaction): busy, nothing changed, and the later release succeeds', async () => {
    const d = await pendingDraft();
    const held = await k.holdRequestRow(d.requestId);
    let r;
    try {
      r = await hk.gwRelease(d.requestId, d.ref);
    } finally {
      await held.release();
    }
    expect(r.status).toBe(503);
    expect(r.json.error).toBe('busy');
    expect(r.json.output).toBeUndefined();
    expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED');
    expect((await hk.gwRelease(d.requestId, await h.ref())).json.release).toBe('RELEASED');
  }, 30_000);
});

describe('H-14: undetermined applicability at release', () => {
  const scopeOf = async (id: string) => (await h.owner<{ scope_values: any }>('select scope_values from action_requests where id = $1', [id]))[0]!.scope_values;
  const setScope = (id: string, v: unknown) => h.owner('update action_requests set scope_values = $2 where id = $1', [id, JSON.stringify(v)]);
  it('POLICY_APPLICABILITY_UNKNOWN: no output, status stays RESULT_RECORDED, the finding is recorded and routed, no provider call; a later complete recheck releases the output', async () => {
    const d = await pendingDraft();
    const original = await scopeOf(d.requestId);
    await setScope(d.requestId, {}); // the stored Rule Scope values are unreadable
    const calls = model.calls;
    const w = await hk.gwRelease(d.requestId, d.ref);
    expect(w.json).toMatchObject({ status: 'RESULT_RECORDED', release: 'WITHHELD', primary_reason_code: 'POLICY_APPLICABILITY_UNKNOWN', hosted_state: 'completed_pending_release' });
    expect(w.json.output).toBeUndefined();
    expect(w.text).not.toContain(DRAFT_TEXT);
    expect((await hk.reevals(d.requestId)).at(-1)).toMatchObject({ decision: 'UNKNOWN_OR_INCOMPLETE', primary_code: 'POLICY_APPLICABILITY_UNKNOWN' });
    const review = await h.owner<{ findings: any[]; payload_summary: any }>(`select findings, payload_summary from audit_events where request_id = $1 and action = 'OUTPUT_RELEASE_REVIEW_NEEDED'`, [d.requestId]);
    expect(review).toHaveLength(1);
    expect(review[0]!.findings[0]).toMatchObject({ code: 'POLICY_APPLICABILITY_UNKNOWN' });
    expect(review[0]!.payload_summary.route_to).toEqual(['SECURITY_OWNER', 'Administrator']);
    // Still pending, and a second undetermined attempt changes nothing either.
    expect((await hk.gwRelease(d.requestId, await h.ref())).json.release).toBe('WITHHELD');
    expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED');
    await setScope(d.requestId, original); // the fault is cleared
    const ok = await hk.gwRelease(d.requestId, await h.ref());
    expect(ok.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
    expect(ok.json.output.text).toBe(DRAFT_TEXT);
    expect(model.calls).toBe(calls);
  });
  it('with a confirmed denial present as well, the confirmed denial wins: OUTPUT_WITHHELD', async () => {
    const d = await pendingDraft();
    await setScope(d.requestId, {});
    await k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'H-14' });
    const w = await hk.gwRelease(d.requestId, d.ref);
    expect(w.json).toMatchObject({ status: 'OUTPUT_WITHHELD', release: 'WITHHELD', primary_reason_code: 'AGENT_NOT_ACTIVE' });
    expect(w.json.output).toBeUndefined();
  });
});

describe('H-08: release evidence', () => {
  it('released, withheld, unavailable and unauthenticated attempts each leave an audit event; with the audit insert failing no output is returned; no event claims client receipt', async () => {
    const d = await hk.draft();
    await hk.gwRelease(d.requestId, d.ref); // later release: RELEASED
    await k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'H-08' });
    await hk.gwRelease(d.requestId, await h.ref()); // WITHHELD
    const refund = await k.submit(); // a request that is not hosted: NOT_AVAILABLE
    const na = await hk.gwRelease(refund.requestId, refund.ref);
    expect(na.json).toMatchObject({ release: 'NOT_AVAILABLE' });
    expect(na.json.output).toBeUndefined();
    const decisions = (await hk.releases(d.requestId)).map((r) => r.decision);
    expect(decisions).toEqual(['RELEASED', 'RELEASED', 'WITHHELD']);
    expect((await hk.releases(refund.requestId)).map((r) => r.decision)).toEqual(['NOT_AVAILABLE']);
    const failedBefore = await k.count(`select count(*) n from audit_events where action = 'GATEWAY_AUTHENTICATION_FAILED'`);
    expect((await hk.gwRelease(d.requestId, d.ref, null)).status).toBe(401); // unauthenticated
    expect((await hk.gwRelease(d.requestId, d.ref, 'x'.repeat(40))).status).toBe(401);
    expect(await k.count(`select count(*) n from audit_events where action = 'GATEWAY_AUTHENTICATION_FAILED'`)).toBe(failedBefore + 2);
    expect((await hk.gwRelease(uuidv7(), d.ref)).status).toBe(404); // unknown request
    expect(await k.count(`select count(*) n from audit_events where action = 'OUTPUT_RELEASE_REJECTED'`)).toBeGreaterThanOrEqual(1);
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let down;
    try {
      const s = (await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null'))[0];
      void s;
      down = await hk.uiRelease('demo-requester', d.requestId);
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(down.status).toBe(503);
    expect(down.json.output).toBeUndefined();
    expect(down.text).not.toContain(DRAFT_TEXT);
    const all = JSON.stringify(await h.owner('select action, payload_summary from audit_events where request_id = $1', [d.requestId]));
    expect(all).not.toMatch(/client (received|confirmed)|delivered to the client|receipt confirmed/i);
    expect(all).not.toContain(DRAFT_TEXT);
  });
});
