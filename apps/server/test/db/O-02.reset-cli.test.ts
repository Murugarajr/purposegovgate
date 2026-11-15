import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { uuidv7 } from '@pgg/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEED_FILE, createResetCheckEnv, type ResetEnv } from './reset-kit';
import { REPO_ROOT, RESET_CHECK_DB_NAME } from './test-target';
// O-02 / P-06, the command line (task 27.2): the runbook of docs/RESET.md run as REAL processes against the disposable database pgg_reset_check. Output carries identifiers, counts and phases only: no
// secret value may appear on stdout or stderr. The refusals of the guards are checked through the real command, including against names that must never be torn down.
let re: ResetEnv;
const dirs: string[] = [];
beforeAll(async () => {
  re = await createResetCheckEnv();
}, 120_000);
afterAll(async () => {
  await re?.drop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
interface Run {
  code: number | null;
  out: string;
  err: string;
}
function operator(args: string[], env: Record<string, string | undefined> = {}, onStart?: (p: ReturnType<typeof spawn>) => void): Promise<Run> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['--import', 'tsx', path.join(REPO_ROOT, 'apps/server/src/operator.ts'), ...args], { cwd: REPO_ROOT, env: { ...re.env, ...env } as NodeJS.ProcessEnv });
    let out = '';
    let err = '';
    p.stdout!.on('data', (d) => (out += d));
    p.stderr!.on('data', (d) => (err += d));
    p.on('close', (code) => resolve({ code, out, err }));
    onStart?.(p);
  });
}
const state = async () => (await re.owner<{ mode: string; reset_phase: string | null; environment_generation: string }>('select mode, reset_phase, environment_generation from system_state'))[0]!;
const secretsIn = (r: Run) => {
  const all = [re.secrets.integrationKey, re.secrets.agentInboundKey, re.secrets.digestKey, re.secrets.sessionSecret, re.secrets.handleSecret, ...Object.values(re.secrets.passwords), process.env.PGG_OWNER_PASSWORD, process.env.PGG_OPERATOR_DB_PASSWORD, process.env.PGG_APP_PASSWORD];
  return all.filter((s): s is string => !!s && (r.out.includes(s) || r.err.includes(s)));
};

describe('the operator command line: the reset runbook, step by step', () => {
  it('refuses without an operator identity or a known subcommand, changing nothing', async () => {
    const noId = await operator(['reset', 'start'], { PGG_OPERATOR_ID: '' });
    expect(noId.code).toBe(2);
    expect(noId.err).toMatch(/PGG_OPERATOR_ID is required/);
    expect((await operator(['reset', 'nonsense'])).code).toBe(2);
    expect((await operator(['reset'])).code).toBe(2);
    expect((await operator(['maintenance', 'nonsense'])).code).toBe(2);
    expect((await state()).mode).toBe('NORMAL');
  }, 60_000);

  it('start, status, a drain that succeeds, an export, refused teardowns, the teardown, and the new generation', async () => {
    const oldGeneration = (await state()).environment_generation;
    const status0 = await operator(['reset', 'status']);
    expect(status0.code, status0.err).toBe(0);
    expect(status0.out).toMatch(/mode: NORMAL/);
    expect(status0.out).toMatch(/NOT_IN_MAINTENANCE/);

    const start = await operator(['reset', 'start']);
    expect(start.code, start.err).toBe(0);
    expect(await state()).toMatchObject({ mode: 'MAINTENANCE', reset_phase: 'STARTED' });
    const early = await operator(['reset', 'export', '--out', path.join(mkdtempSync(path.join(tmpdir(), 'pgg-cli-')), 'early.json')]);
    expect(early.code).toBe(1);
    expect(early.err).toMatch(/WRONG_PHASE/);

    const drain = await operator(['reset', 'drain', '--timeout', '20']);
    expect(drain.code, drain.err).toBe(0);
    expect(drain.out).toMatch(/Quiescent/);
    expect((await operator(['reset', 'drain', '--timeout', '0'])).code).toBe(2); // a bad timeout is a usage error, not a state change
    expect((await state()).reset_phase).toBe('QUIESCENT');

    const dir = mkdtempSync(path.join(tmpdir(), 'pgg-cli-'));
    dirs.push(dir);
    const inRepo = await operator(['reset', 'export', '--out', path.join(REPO_ROOT, 'docs', 'reset-export.json')]);
    expect(inRepo.code).toBe(1);
    expect(inRepo.err).toMatch(/EXPORT_PATH_IN_REPOSITORY/);
    expect(existsSync(path.join(REPO_ROOT, 'docs', 'reset-export.json'))).toBe(false);
    expect((await operator(['reset', 'export'])).code).toBe(1); // --out is required
    const target = path.join(dir, 'export.json');
    const exp = await operator(['reset', 'export', '--out', target]);
    expect(exp.code, exp.err).toBe(0);
    expect(exp.out).toMatch(/sha256 [0-9a-f]{64}/);
    expect(exp.out).toMatch(/does not survive teardown/);
    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect((await state()).reset_phase).toBe('EXPORTED');

    // Refused teardowns: no confirmation, the wrong confirmation, and databases that are never torn down, named through the real command. Nothing changes.
    const config = ['--config', SEED_FILE];
    const noConfirm = await operator(['reset', 'teardown', ...config]);
    expect(noConfirm.code).toBe(1);
    expect(noConfirm.err).toMatch(/TEARDOWN_CONFIRMATION_REQUIRED/);
    const wrong = await operator(['reset', 'teardown', ...config, '--confirm-database', 'pgg_dev']);
    expect(wrong.code).toBe(1);
    expect(wrong.err).toMatch(/TEARDOWN_CONFIRMATION_MISMATCH/);
    const protectedDb = await operator(['reset', 'teardown', ...config, '--confirm-database', 'pgg_test'], { PGG_DB_NAME: 'pgg_test' });
    expect(protectedDb.code).toBe(1);
    expect(protectedDb.err).toMatch(/TEARDOWN_TARGET_PROTECTED/);
    expect(await state()).toMatchObject({ reset_phase: 'EXPORTED', environment_generation: oldGeneration });

    const tear = await operator(['reset', 'teardown', ...config, '--confirm-database', RESET_CHECK_DB_NAME]);
    expect(tear.code, tear.err).toBe(0);
    expect(tear.out).toMatch(/teardown complete/);
    expect(tear.out).toContain(oldGeneration);
    expect(tear.out).toMatch(/did not survive/);
    const now = await state();
    expect(now).toMatchObject({ mode: 'NORMAL', reset_phase: null });
    expect(now.environment_generation).not.toBe(oldGeneration);
    expect((await re.owner<{ action: string }>('select action from audit_events order by seq limit 1'))[0]!.action).toBe('ENVIRONMENT_RESET_COMPLETED');
    for (const r of [status0, start, early, drain, inRepo, exp, noConfirm, wrong, protectedDb, tear]) expect(secretsIn(r)).toEqual([]);
  }, 180_000);

  it('maintenance inspect and exit, and Ctrl-C during a drain aborts the reset and stays in MAINTENANCE', async () => {
    expect((await operator(['reset', 'start'])).code).toBe(0);
    expect((await operator(['maintenance', 'exit'])).code).toBe(1); // needs the phrase
    expect((await state()).mode).toBe('MAINTENANCE');
    const inspect = await operator(['maintenance', 'inspect']);
    expect(inspect.code, inspect.err).toBe(0);
    expect(inspect.out).toMatch(/reset history since the last start/);
    expect(inspect.out).toMatch(/ENVIRONMENT_RESET_STARTED/);
    expect(inspect.out).toMatch(/last audit events/);
    const abort = await operator(['reset', 'abort']);
    expect(abort.code, abort.err).toBe(0);
    expect((await state()).reset_phase).toBe('ABORTED');

    // A server that never goes away keeps the drain waiting; the retry from ABORTED is the readiness signal, then Ctrl-C.
    await re.owner(`begin; select pg_advisory_xact_lock(5201); set local session_replication_role = replica; insert into process_heartbeats (process, instance_id) values ('server', '${uuidv7()}'); commit`);
    const keepAlive = setInterval(() => void re.owner(`update process_heartbeats set heartbeat_at = now()`).catch(() => undefined), 2000);
    try {
      const drain = await operator(['reset', 'drain', '--timeout', '120'], {}, (p) => {
        void (async () => {
          for (let i = 0; i < 200; i++) {
            const n = Number((await re.owner<{ n: string }>(`select count(*) n from audit_events where action = 'ENVIRONMENT_RESET_DRAIN_RETRIED'`))[0]!.n);
            if (n > 0) return void p.kill('SIGINT');
            await new Promise((r) => setTimeout(r, 100));
          }
          p.kill('SIGKILL');
        })();
      });
      expect(drain.code, drain.err).toBe(1);
      expect(drain.err).toMatch(/interrupted/);
      expect(await state()).toMatchObject({ mode: 'MAINTENANCE', reset_phase: 'ABORTED' });
      const last = (await re.owner<{ payload_summary: { reason: string } }>(`select payload_summary from audit_events where action = 'ENVIRONMENT_RESET_ABORTED' order by seq desc limit 1`))[0]!;
      expect(last.payload_summary.reason).toBe('OPERATOR_INTERRUPTED');
    } finally {
      clearInterval(keepAlive);
    }
    await re.owner(`begin; select pg_advisory_xact_lock(5201); set local session_replication_role = replica; delete from process_heartbeats; commit`);
    const exit = await operator(['maintenance', 'exit', '--confirm', 'EXIT MAINTENANCE']);
    expect(exit.code, exit.err).toBe(0);
    expect(exit.out).toMatch(/Nothing was restarted, replayed or released/);
    expect(await state()).toMatchObject({ mode: 'NORMAL', reset_phase: null });
  }, 180_000);
});
