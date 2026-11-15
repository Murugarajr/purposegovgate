import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { uuidv7 } from '@pgg/core';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SKIP_EXPORT_PHRASE, resetDrain, resetExport, resetSkipExport, resetStart, type ResetContext } from '../../src/reset/commands';
import { ResetRefused } from '../../src/reset/guards';
import { resetTeardown, type TeardownInput } from '../../src/reset/teardown';
import { OPERATOR_ID, SEED_FILE, createResetCheckEnv, type ResetEnv } from './reset-kit';
import { refundKit } from './refund-kit';
import { REPO_ROOT, RESET_CHECK_DB_NAME } from './test-target';
// P-06 (task 27.2, R29.4, R29.7, R29.17, R29.26, R34.18, R34.19, design 8.2, 8.4, S6 amendments 1, 2, 10): teardown replaces the schema of the disposable database pgg_reset_check, seeds a NEW
// generation (the digest key ID is unchanged), and writes the reset into the first audit event of the new environment. Old-generation traffic is refused. Every refusal happens before anything is
// dropped, and the owner credential is used only for the drop and the migration.
let re: ResetEnv;
let ctx: ResetContext;
const dirs: string[] = [];
const roots = { repoRoot: REPO_ROOT, webRoots: [path.join(REPO_ROOT, 'apps/web')] };
beforeAll(async () => {
  re = await createResetCheckEnv();
  ctx = { db: re.operator, operatorId: OPERATOR_ID };
}, 120_000);
afterAll(async () => {
  await re?.drop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
afterEach(async () => {
  await re.owner(`begin; select pg_advisory_xact_lock(5201); set local session_replication_role = replica; update system_state set mode = 'NORMAL', reset_phase = null; delete from process_heartbeats; commit`).catch(() => undefined);
});
const teardownInput = (over: Partial<TeardownInput> = {}): TeardownInput => ({
  ctx, database: RESET_CHECK_DB_NAME, confirmDatabase: RESET_CHECK_DB_NAME, seedConfigPath: SEED_FILE, env: re.env, ...over,
});
const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (err) {
    if (err instanceof ResetRefused) return err.code;
    throw err;
  }
  return 'NOT_REFUSED';
};
const toQuiescent = async () => {
  await resetStart(ctx);
  const r = await resetDrain(ctx, { timeoutMs: 3000, pollMs: 50 });
  if (r.outcome !== 'QUIESCENT') throw new Error('not quiescent');
};
const exported = async () => {
  await toQuiescent();
  const dir = mkdtempSync(path.join(tmpdir(), 'pgg-p06-'));
  dirs.push(dir);
  return resetExport(ctx, { out: path.join(dir, 'export.json'), roots });
};
const skipped = async () => {
  await toQuiescent();
  await resetSkipExport(ctx, SKIP_EXPORT_PHRASE);
};
const snapshot = async () => ({
  generation: (await re.owner<{ environment_generation: string }>('select environment_generation from system_state'))[0]!.environment_generation,
  requests: (await re.owner<{ n: string }>('select count(*) n from action_requests'))[0]!.n,
  audit: (await re.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n,
});
const firstEvents = () => re.owner<{ action: string; actor_id: string; resource_id: string; environment_generation: string; payload_summary: any }>(
  'select action, actor_id, resource_id, environment_generation, payload_summary from audit_events order by seq limit 3');

describe('P-06: teardown, a new generation, and old-generation traffic', () => {
  it('replaces the schema with a new generation whose FIRST audit event records the reset; the old environment is gone; old-generation requests, references and sessions are refused', async () => {
    // The old environment, with a request, a requester reference and a session.
    let h = await re.harness();
    const k = refundKit(h);
    const oldGeneration = h.generation;
    const oldRef = await h.ref();
    const oldBody = h.body();
    const oldRequest = await h.post(oldBody, { ref: oldRef });
    expect(oldRequest.status).toBe(200);
    const oldRequestId = oldRequest.json.request_id as string;
    const oldSession = await k.login('demo-requester');
    expect((await h.app.inject({ method: 'GET', url: '/api/v1/session', headers: { cookie: oldSession.cookie } })).statusCode).toBe(200);
    const preResetEvents = Number((await re.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n);
    expect(preResetEvents).toBeGreaterThan(2);
    await h.close(); // the operator stopped the server

    const exportResult = await exported();
    const startedAt = Date.now();
    const result = await resetTeardown(teardownInput());
    const finishedAt = Date.now();

    expect(result.previousGeneration).toBe(oldGeneration);
    expect(result.generation).not.toBe(oldGeneration);
    expect(result.generation).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/); // a new UUIDv7
    expect(result.exportState).toBe('EXPORTED');
    expect(result.migrations.length).toBeGreaterThanOrEqual(10); // the schema really was rebuilt from nothing
    expect(await re.refreshGeneration()).toBe(result.generation);
    expect(await re.owner('select mode, reset_phase, digest_key_id, entered_by from system_state')).toEqual([{ mode: 'NORMAL', reset_phase: null, digest_key_id: 'dk-1', entered_by: OPERATOR_ID }]);

    // The old environment did not survive; the reset is the first thing the new one says about itself.
    expect((await re.owner<{ n: string }>('select count(*) n from action_requests'))[0]!.n).toBe('0');
    expect((await re.owner<{ n: string }>('select count(*) n from audit_events where environment_generation = $1', [oldGeneration]))[0]!.n).toBe('0');
    expect((await re.owner<{ n: string }>('select count(*) n from sessions'))[0]!.n).toBe('0');
    const [first, second] = await firstEvents();
    expect(first).toMatchObject({ action: 'ENVIRONMENT_RESET_COMPLETED', actor_id: OPERATOR_ID, resource_id: result.generation, environment_generation: result.generation });
    expect(first!.payload_summary).toMatchObject({
      new_generation: result.generation, previous_generation: oldGeneration, operator_id: OPERATOR_ID, export: 'taken', export_sha256: exportResult.sha256, export_bytes: exportResult.bytes, digest_key_id: 'dk-1',
    });
    const completedAt = Date.parse(first!.payload_summary.completed_at_utc);
    expect(completedAt).toBeGreaterThanOrEqual(startedAt);
    expect(completedAt).toBeLessThanOrEqual(finishedAt + 1000);
    expect(first!.payload_summary.phase_history.map((p: { action: string }) => p.action)).toEqual(['ENVIRONMENT_RESET_STARTED', 'ENVIRONMENT_RESET_QUIESCENT', 'ENVIRONMENT_RESET_EXPORTED']);
    expect(first!.payload_summary.note).toMatch(/did not survive/);
    expect(first!.payload_summary.note).toMatch(/no continuous or tamper-proof chain/);
    expect(second).toMatchObject({ action: 'ENVIRONMENT_SEEDED', resource_id: result.generation });
    for (const secret of [re.secrets.integrationKey, ...Object.values(re.secrets.passwords)]) expect(JSON.stringify([first, second])).not.toContain(secret);

    // P-06: the new environment refuses everything that belongs to the old one.
    h = await re.harness();
    try {
      const k2 = refundKit(h);
      const freshRef = await h.ref();
      expect(h.generation).toBe(result.generation);
      const staleBody = await h.post(h.body({ environment_generation: oldGeneration }), { ref: freshRef });
      expect(staleBody.status).toBe(409);
      expect(staleBody.json.error).toBe('ENVIRONMENT_GENERATION_MISMATCH');
      // The requester reference of the old generation lived in the destroyed database, so after a teardown it is simply unknown (not a generation mismatch): the request is INCOMPLETE, evaluated for nothing, and
      // creates no idempotency mapping; a lookup with it is refused as an invalid requester session. The only place a generation is still carried is the request body, which is refused above.
      const staleRefBody = h.body();
      const staleRef = await h.post(staleRefBody, { ref: oldRef });
      expect(staleRef.json.status).toBe('INCOMPLETE');
      expect(staleRef.json.primary_reason_code ?? staleRef.json.reason_code).toBe('GOVERNANCE_CONTEXT_INCOMPLETE');
      expect((await re.owner<{ n: string }>('select count(*) n from idempotency_mappings where idempotency_key = $1', [staleRefBody.idempotency_key]))[0]!.n).toBe('0');
      const staleLookup = await k2.lookup('id', oldRequestId, oldRef);
      expect(staleLookup.status).toBe(401);
      expect(staleLookup.json.error).toBe('requester_session_invalid');
      const gone = await k2.lookup('id', oldRequestId, freshRef); // the old request does not exist here, and says nothing about it
      expect(gone.status).toBe(404);
      expect(JSON.stringify(gone.json)).not.toContain(oldRequestId);
      expect((await k2.lookup('key', oldBody.idempotency_key as string, freshRef)).status).toBe(404);
      expect((await h.app.inject({ method: 'GET', url: '/api/v1/session', headers: { cookie: oldSession.cookie } })).statusCode).toBe(401);
      // The new generation works.
      const ok = await h.post(h.body(), { ref: freshRef });
      expect(ok.status).toBe(200);
      expect(ok.json.request_id).toBeTruthy();
      expect((await k2.login('demo-requester')).cookie).toBeTruthy();
    } finally {
      await h.close();
    }
  }, 120_000);

  it('a skipped export is recorded as skipped in the new first event, with no export digest', async () => {
    const before = await snapshot();
    await skipped();
    const result = await resetTeardown(teardownInput());
    expect(result.exportState).toBe('EXPORT_SKIPPED');
    expect(result.previousGeneration).toBe(before.generation);
    expect(result.generation).not.toBe(before.generation);
    await re.refreshGeneration();
    const [first] = await firstEvents();
    expect(first!.action).toBe('ENVIRONMENT_RESET_COMPLETED');
    expect(first!.payload_summary).toMatchObject({ export: 'skipped', export_sha256: null, previous_generation: before.generation });
    expect(first!.payload_summary.phase_history.map((p: { action: string }) => p.action)).toEqual(['ENVIRONMENT_RESET_STARTED', 'ENVIRONMENT_RESET_QUIESCENT', 'ENVIRONMENT_RESET_EXPORT_SKIPPED']);
  }, 60_000);

  it('the operator role cannot drop anything: teardown needs the owner credential, which only teardown uses', async () => {
    await expect(sql`drop schema pgg cascade`.execute(re.operator)).rejects.toMatchObject({ code: '42501' });
    expect((await snapshot()).generation).toBe(re.secrets.generation);
  });
});

describe('every refusal happens before anything is dropped', () => {
  const intact = async (run: () => Promise<unknown>) => {
    const before = await snapshot();
    const code = await refusal(run());
    const after = await snapshot();
    expect({ ...after, audit: undefined }).toEqual({ ...before, audit: undefined }); // the generation and the data are still there
    return code;
  };
  it('outside a reset, and before the export or skip', async () => {
    expect(await intact(() => resetTeardown(teardownInput()))).toBe('NOT_IN_MAINTENANCE');
    await toQuiescent();
    expect(await intact(() => resetTeardown(teardownInput()))).toBe('WRONG_PHASE');
  }, 60_000);
  it('a missing or wrong confirmation, a protected database and an unlisted database', async () => {
    await toQuiescent();
    await resetSkipExport(ctx, SKIP_EXPORT_PHRASE);
    expect(await intact(() => resetTeardown(teardownInput({ confirmDatabase: undefined })))).toBe('TEARDOWN_CONFIRMATION_REQUIRED');
    expect(await intact(() => resetTeardown(teardownInput({ confirmDatabase: 'pgg_reset' })))).toBe('TEARDOWN_CONFIRMATION_MISMATCH');
    // A protected or unlisted name is refused by the guard before any connection is opened, so these cannot touch the named database.
    expect(await intact(() => resetTeardown(teardownInput({ database: 'pgg_test', confirmDatabase: 'pgg_test' })))).toBe('TEARDOWN_TARGET_PROTECTED');
    expect(await intact(() => resetTeardown(teardownInput({ database: 'postgres', confirmDatabase: 'postgres' })))).toBe('TEARDOWN_TARGET_PROTECTED');
    expect(await intact(() => resetTeardown(teardownInput({ database: 'pgg_somewhere_else', confirmDatabase: 'pgg_somewhere_else' })))).toBe('TEARDOWN_TARGET_NOT_ALLOWED');
    expect(await intact(() => resetTeardown(teardownInput({ env: { ...re.env, PGG_RESET_ALLOWED_DATABASES: 'pgg_dev,pgg_test' }, database: 'pgg_dev', confirmDatabase: 'pgg_dev' })))).toBe('TEARDOWN_TARGET_PROTECTED');
  }, 60_000);
  it('missing seed inputs and a missing owner credential stop it while the old environment still exists', async () => {
    await toQuiescent();
    await resetSkipExport(ctx, SKIP_EXPORT_PHRASE);
    expect(await intact(() => resetTeardown(teardownInput({ env: { ...re.env, INTEGRATION_KEY: '' } })))).toBe('SEED_INPUT_INVALID');
    const noPassword = { ...re.env };
    delete noPassword.SEED_PASSWORD_DEMO_REQUESTER;
    expect(await intact(() => resetTeardown(teardownInput({ env: noPassword })))).toBe('SEED_INPUT_INVALID');
    expect(await intact(() => resetTeardown(teardownInput({ seedConfigPath: path.join(tmpdir(), 'no-such-seed.json') })))).toBe('SEED_INPUT_INVALID');
    const noOwner = { ...re.env };
    delete noOwner.PGG_OWNER_PASSWORD;
    expect(await intact(() => resetTeardown(teardownInput({ env: noOwner })))).toBe('OWNER_CREDENTIAL_REQUIRED');
    expect(await intact(() => resetTeardown(teardownInput({ ctx: { db: re.operator, operatorId: '' } })))).toBe('OPERATOR_ID_REQUIRED');
    // Nothing above changed the phase: the teardown is still allowed.
    expect((await re.owner<{ reset_phase: string }>('select reset_phase from system_state'))[0]!.reset_phase).toBe('EXPORT_SKIPPED');
  }, 60_000);
  it('a server heartbeat or an active lease that reappears after the export aborts the reset and drops nothing (R29.17)', async () => {
    await toQuiescent();
    await resetSkipExport(ctx, SKIP_EXPORT_PHRASE);
    await re.owner(`begin; select pg_advisory_xact_lock(5201); set local session_replication_role = replica; insert into process_heartbeats (process, instance_id) values ('server', '${uuidv7()}'); commit`);
    const before = await snapshot();
    expect(await refusal(resetTeardown(teardownInput()))).toBe('QUIESCENCE_LOST');
    const after = await snapshot();
    expect(after.generation).toBe(before.generation);
    expect(after.requests).toBe(before.requests);
    expect((await re.owner<{ reset_phase: string; mode: string }>('select reset_phase, mode from system_state'))[0]).toEqual({ reset_phase: 'ABORTED', mode: 'MAINTENANCE' });
    const aborted = (await re.owner<{ payload_summary: any }>(`select payload_summary from audit_events where action = 'ENVIRONMENT_RESET_ABORTED' order by seq desc limit 1`))[0]!.payload_summary;
    expect(aborted).toMatchObject({ reason: 'TEARDOWN_RECHECK_FAILED', from_phase: 'EXPORT_SKIPPED' });
    expect(JSON.stringify(aborted.blockers)).toMatch(/LIVE_SERVER_HEARTBEAT/);
  }, 60_000);
});
