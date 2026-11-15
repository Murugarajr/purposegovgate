import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { uuidv7 } from '@pgg/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DISPATCH_GRACE_MS, sweepDispatchOnce } from '../../src/execute/dispatch-sweeper';
import {
  SKIP_EXPORT_PHRASE,
  resetDrain,
  resetExport,
  resetSkipExport,
  resetStart,
  type ResetContext,
} from '../../src/reset/commands';
import { ResetRefused } from '../../src/reset/guards';
import { type Harness, IDS } from './harness';
import { hostedKit } from './hosted-kit';
import { DRAFT_TEXT, gate, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { OPERATOR_ID, createResetCheckEnv, type ResetEnv } from './reset-kit';
import { refundKit } from './refund-kit';
import { REPO_ROOT } from './test-target';
// O-02 (task 27.2, R29.12, R29.13, R29.23, R29.24, design 8.2 and 8.5): the reset export is a redacted, versioned summary written outside the repository; a failure aborts the reset unless the
// operator skips explicitly; cancelling after the start aborts. The export is built from the operator role's read grants only, so the tests also prove what it cannot contain.
let re: ResetEnv;
let h: Harness;
let k: ReturnType<typeof refundKit>;
let hk: ReturnType<typeof hostedKit>;
let model: ScriptedProvider;
let ctx: ResetContext;
const dirs: string[] = [];
const roots = { repoRoot: REPO_ROOT, webRoots: [path.join(REPO_ROOT, 'apps/web')] };
const outDir = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'pgg-o02-'));
  dirs.push(d);
  return d;
};
beforeAll(async () => {
  re = await createResetCheckEnv();
  model = scriptedProvider();
  h = await re.harness({ model });
  k = refundKit(h);
  hk = hostedKit(h, k);
  ctx = { db: re.operator, operatorId: OPERATOR_ID };
}, 120_000);
afterAll(async () => {
  await h?.close();
  await re?.drop();
  for (const d of dirs) {
    chmodSync(d, 0o700);
    rmSync(d, { recursive: true, force: true });
  }
});
afterEach(async () => {
  await k.govern(`update system_state set mode = 'NORMAL', reset_phase = null; delete from process_heartbeats`);
});
const state = async () => (await re.owner<{ mode: string; reset_phase: string | null }>('select mode, reset_phase from system_state'))[0]!;
const auditRows = (action: string) => re.owner<{ actor_id: string; payload_summary: any }>('select actor_id, payload_summary from audit_events where action = $1 order by seq', [action]);
const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (err) {
    if (err instanceof ResetRefused) return err.code;
    throw err;
  }
  return 'NOT_REFUSED';
};
const quiescent = async () => {
  await resetStart(ctx);
  const r = await resetDrain(ctx, { timeoutMs: 3000, pollMs: 50 });
  if (r.outcome !== 'QUIESCENT') throw new Error(`not quiescent: ${JSON.stringify(r)}`);
};
const deepKeys = (v: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(v)) v.forEach((x) => deepKeys(x, out));
  else if (v && typeof v === 'object') {
    for (const [key, val] of Object.entries(v)) {
      out.add(key);
      deepKeys(val, out);
    }
  }
  return out;
};

describe('O-02: the export', () => {
  it('is a redacted, versioned summary; DISPATCHED and unknown outcomes are marked; it holds none of the protected data; it is written 0600 outside the repository and its digest is audited', async () => {
    // Real data: an approval-pending refund (Material Parameters), a completed hosted draft (stored model output), an unrecorded in-flight call, and an unknown outcome.
    const refund = await k.submit();
    const done = await hk.draft();
    expect((await hk.request(done.requestId)).status).toBe('EXECUTED'); // released: its text went to the caller and is stored
    // The overdue call is dispatched FIRST, so a clock set just past its deadline leaves the later, in-flight call alone.
    const holdB = gate();
    model.script.push({ holdUntil: holdB.promise });
    let calls = model.calls;
    const overdue = hk.draft();
    await model.reached(calls + 1);
    const overdueId = (await h.owner<{ id: string }>(`select id from action_requests where status = 'DISPATCHED' order by created_at desc limit 1`))[0]!.id;
    const holdA = gate();
    model.script.push({ holdUntil: holdA.promise });
    calls = model.calls;
    const inFlight = hk.draft();
    await model.reached(calls + 1);
    const inFlightId = (await h.owner<{ id: string }>(`select id from action_requests where status = 'DISPATCHED' and id <> $1 order by created_at desc limit 1`, [overdueId]))[0]!.id;
    const due = new Date(new Date((await hk.request(overdueId)).dispatched_at!).getTime() + h.config.modelTimeoutMs + DISPATCH_GRACE_MS + 1);
    await resetStart(ctx);
    await sweepDispatchOnce({ db: h.db, modelTimeoutMs: h.config.modelTimeoutMs, clock: () => due });
    expect((await hk.request(overdueId)).status).toBe('OUTCOME_UNKNOWN');
    // The in-flight call's lease is released here to stand for "the server that would have recorded it was stopped": its outcome stays unrecorded.
    await h.owner('update dispatch_leases set released_at = now() where request_id = $1', [inFlightId]);
    expect((await hk.request(inFlightId)).status).toBe('DISPATCHED');
    const drained = await resetDrain(ctx, { timeoutMs: 3000, pollMs: 50 });
    expect(drained.outcome).toBe('QUIESCENT');

    const dir = outDir();
    const target = path.join(dir, 'reset-export.json');
    const result = await resetExport(ctx, { out: target, roots });
    const text = readFileSync(target, 'utf8');
    const doc = JSON.parse(text);

    // Where and how it was written.
    expect(path.relative(REPO_ROOT, result.path).startsWith('..')).toBe(true);
    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['reset-export.json']);
    expect(result.sha256).toBe(createHash('sha256').update(text).digest('hex'));
    expect(await state()).toMatchObject({ mode: 'MAINTENANCE', reset_phase: 'EXPORTED' });
    const [audited] = await auditRows('ENVIRONMENT_RESET_EXPORTED');
    expect(audited!.actor_id).toBe(OPERATOR_ID);
    expect(audited!.payload_summary).toMatchObject({ export_taken: true, format: 'reset-export/1', sha256: result.sha256, bytes: result.bytes, from_phase: 'QUIESCENT', phase: 'EXPORTED' });
    expect(JSON.stringify(audited!.payload_summary)).not.toContain(path.basename(dir)); // the location is not recorded

    // What it says.
    expect(doc).toMatchObject({ format: 'reset-export/1', taken_by_operator: OPERATOR_ID, environment: { generation: h.generation, mode: 'MAINTENANCE', reset_phase: 'QUIESCENT' } });
    expect(doc.label).toMatch(/not a legal or compliance certification/);
    expect(doc.notes.join(' ')).toMatch(/not tamper-proof/);
    expect(doc.notes.join(' ')).toMatch(/does not survive teardown/);
    expect(doc.counts.requests).toBe(doc.requests.length);
    expect(doc.counts.audit_events).toBe(doc.audit_events.length);
    const byId = new Map<string, any>(doc.requests.map((r: any) => [r.request_id, r]));
    expect(byId.get(inFlightId)).toMatchObject({ status: 'DISPATCHED', outcome_state: 'IN_FLIGHT', outcome_note: 'unrecorded outcome' });
    expect(byId.get(overdueId)).toMatchObject({ status: 'OUTCOME_UNKNOWN', outcome_state: 'UNKNOWN', outcome_note: 'unknown outcome' });
    expect(byId.get(refund.requestId)).toMatchObject({ status: 'AWAITING_APPROVAL', action_class: 'LOCAL_WRITE' });
    expect(byId.get(refund.requestId).approval_tasks[0]).toMatchObject({ status: 'PENDING' });
    expect(byId.get(refund.requestId).decisions[0]).toMatchObject({ kind: 'INITIAL', decision: 'REQUIRE_APPROVAL' });
    expect(doc.audit_events.some((e: any) => e.action === 'ENVIRONMENT_RESET_QUIESCENT')).toBe(true);

    // What it cannot say: no Material Parameters, digest, stored output, requester reference, idempotency key, credential or audit payload.
    const forbiddenValues = [
      DRAFT_TEXT, 'Damaged item received', 'TCK-1042', refund.digest, refund.key, refund.ref, done.key, done.ref, re.secrets.integrationKey, re.secrets.agentInboundKey, re.secrets.digestKey,
      re.secrets.sessionSecret, re.secrets.handleSecret, ...Object.values(re.secrets.passwords),
    ];
    for (const v of forbiddenValues) expect(text, `export contains a protected value (${String(v).slice(0, 6)}...)`).not.toContain(v);
    const keys = deepKeys(doc);
    for (const bad of ['material_params', 'request_digest', 'output', 'payload_summary', 'findings', 'idempotency_key', 'requester_ref', 'key_hash', 'password_hash', 'token_hash']) {
      expect(keys.has(bad), `key ${bad}`).toBe(false);
    }
    holdA.open();
    holdB.open();
    await Promise.allSettled([inFlight, overdue]);
    expect(IDS.draftTool).toBeTruthy();
  }, 90_000);

  it('a refused path changes nothing: inside the repository, or a file that exists', async () => {
    await quiescent();
    const before = (await re.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n;
    expect(await refusal(resetExport(ctx, { out: path.join(REPO_ROOT, 'docs', 'reset-export.json'), roots }))).toBe('EXPORT_PATH_IN_REPOSITORY');
    expect(existsSync(path.join(REPO_ROOT, 'docs', 'reset-export.json'))).toBe(false);
    const dir = outDir();
    const first = path.join(dir, 'a.json');
    await resetExport(ctx, { out: first, roots });
    expect(await refusal(resetExport(ctx, { out: first, roots }))).toBe('EXPORT_PATH_EXISTS');
    expect(readFileSync(first, 'utf8')).toContain('reset-export/1'); // untouched
    expect(await state()).toMatchObject({ reset_phase: 'EXPORTED' });
    expect(Number((await re.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n)).toBe(Number(before) + 1); // only the one successful export is audited
  }, 60_000);

  it('an export is refused before Quiescence, and nothing is written', async () => {
    await resetStart(ctx);
    const dir = outDir();
    expect(await refusal(resetExport(ctx, { out: path.join(dir, 'early.json'), roots }))).toBe('WRONG_PHASE');
    expect(readdirSync(dir)).toEqual([]);
    expect(await state()).toMatchObject({ reset_phase: 'STARTED' });
  });

  it('a failure to write aborts the reset, writes nothing, and the operator can drain again and skip explicitly', async () => {
    await quiescent();
    const dir = outDir();
    chmodSync(dir, 0o500); // the path validates, the write fails
    expect(await refusal(resetExport(ctx, { out: path.join(dir, 'x.json'), roots }))).toBe('EXPORT_WRITE_FAILED');
    chmodSync(dir, 0o700);
    expect(readdirSync(dir)).toEqual([]);
    expect(await state()).toMatchObject({ mode: 'MAINTENANCE', reset_phase: 'ABORTED' });
    expect((await auditRows('ENVIRONMENT_RESET_ABORTED')).at(-1)!.payload_summary).toMatchObject({ reason: 'EXPORT_FAILED', from_phase: 'QUIESCENT' });
    // Skipping needs the phrase, and Quiescence again.
    expect(await refusal(resetSkipExport(ctx, SKIP_EXPORT_PHRASE))).toBe('WRONG_PHASE');
    expect((await resetDrain(ctx, { timeoutMs: 3000, pollMs: 50 })).outcome).toBe('QUIESCENT');
    expect(await refusal(resetSkipExport(ctx, undefined))).toBe('CONFIRMATION_REQUIRED');
    expect(await refusal(resetSkipExport(ctx, 'skip export'))).toBe('CONFIRMATION_REQUIRED');
    expect(await state()).toMatchObject({ reset_phase: 'QUIESCENT' });
    await resetSkipExport(ctx, SKIP_EXPORT_PHRASE);
    expect(await state()).toMatchObject({ mode: 'MAINTENANCE', reset_phase: 'EXPORT_SKIPPED' });
    const skipped = (await auditRows('ENVIRONMENT_RESET_EXPORT_SKIPPED')).at(-1)!;
    expect(skipped.actor_id).toBe(OPERATOR_ID);
    expect(skipped.payload_summary).toMatchObject({ export_taken: false, from_phase: 'QUIESCENT', phase: 'EXPORT_SKIPPED' });
    expect(await refusal(resetExport(ctx, { out: path.join(outDir(), 'late.json'), roots }))).toBe('WRONG_PHASE');
  }, 60_000);

  it('if Quiescence is lost after the drain, neither the export nor the skip goes ahead: the reset is aborted and no file is left', async () => {
    await quiescent();
    await k.govern(`insert into process_heartbeats (process, instance_id) values ('server', '${uuidv7()}')`); // a server came back
    const dir = outDir();
    expect(await refusal(resetExport(ctx, { out: path.join(dir, 'x.json'), roots }))).toBe('QUIESCENCE_LOST');
    expect(readdirSync(dir)).toEqual([]);
    expect(await state()).toMatchObject({ reset_phase: 'ABORTED' });
    await k.govern('delete from process_heartbeats');
    expect((await resetDrain(ctx, { timeoutMs: 3000, pollMs: 50 })).outcome).toBe('QUIESCENT');
    await k.govern(`insert into process_heartbeats (process, instance_id) values ('server', '${uuidv7()}')`);
    expect(await refusal(resetSkipExport(ctx, SKIP_EXPORT_PHRASE))).toBe('QUIESCENCE_LOST');
    expect(await state()).toMatchObject({ reset_phase: 'ABORTED' });
  }, 60_000);
});
