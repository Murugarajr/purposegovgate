import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { writeExportFile } from '../../src/reset/export';
import { ALLOWED_DATABASES_VAR, NEVER_TEARDOWN, ResetRefused, assertExportPath, assertTeardownTarget, teardownAllowList } from '../../src/reset/guards';
// Task 27.2 (S6 amendment 1 and design 8.2, R29.12 to R29.14): the two guards of the destructive reset commands, without a database.
const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), 'pgg-reset-guards-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const refusal = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    if (err instanceof ResetRefused) return err.code;
    throw err;
  }
  return 'NOT_REFUSED';
};

describe('teardown target guard', () => {
  it('allows only the built-in disposable database, with the exact confirmation', () => {
    expect(teardownAllowList({})).toEqual(['pgg_reset_check']);
    expect(refusal(() => assertTeardownTarget({ database: 'pgg_reset_check', confirmDatabase: 'pgg_reset_check', env: {} }))).toBe('NOT_REFUSED');
    expect(refusal(() => assertTeardownTarget({ database: 'pgg_reset_check', confirmDatabase: undefined, env: {} }))).toBe('TEARDOWN_CONFIRMATION_REQUIRED');
    expect(refusal(() => assertTeardownTarget({ database: 'pgg_reset_check', confirmDatabase: '', env: {} }))).toBe('TEARDOWN_CONFIRMATION_REQUIRED');
    expect(refusal(() => assertTeardownTarget({ database: 'pgg_reset_check', confirmDatabase: 'pgg_reset_chec', env: {} }))).toBe('TEARDOWN_CONFIRMATION_MISMATCH');
    expect(refusal(() => assertTeardownTarget({ database: 'pgg_reset_check', confirmDatabase: 'PGG_RESET_CHECK', env: {} }))).toBe('TEARDOWN_CONFIRMATION_MISMATCH');
  });
  it('refuses every protected database and any unlisted name, even when confirmed', () => {
    for (const name of NEVER_TEARDOWN) expect(refusal(() => assertTeardownTarget({ database: name, confirmDatabase: name, env: {} })), name).toBe('TEARDOWN_TARGET_PROTECTED');
    for (const name of ['pgg_prod', 'demo', 'pgg_reset_check2', 'pgg_reset_check; drop database x', '']) {
      expect(refusal(() => assertTeardownTarget({ database: name, confirmDatabase: name, env: {} })), name).toBe('TEARDOWN_TARGET_NOT_ALLOWED');
    }
  });
  it('the host environment can add a plain database name, and can never add a protected one', () => {
    const env = { [ALLOWED_DATABASES_VAR]: ' pgg_demo_scratch , pgg_dev,postgres,pgg_test, bad name,pgg_e2e,template1' };
    expect(teardownAllowList(env)).toEqual(['pgg_reset_check', 'pgg_demo_scratch']);
    expect(refusal(() => assertTeardownTarget({ database: 'pgg_demo_scratch', confirmDatabase: 'pgg_demo_scratch', env }))).toBe('NOT_REFUSED');
    for (const name of ['pgg_dev', 'postgres', 'pgg_test', 'pgg_e2e', 'template1', 'template0']) {
      expect(refusal(() => assertTeardownTarget({ database: name, confirmDatabase: name, env })), name).toBe('TEARDOWN_TARGET_PROTECTED');
    }
    expect(refusal(() => assertTeardownTarget({ database: 'bad name', confirmDatabase: 'bad name', env }))).toBe('TEARDOWN_TARGET_NOT_ALLOWED');
  });
  it('the refusal messages name no secret and no credential', () => {
    try {
      assertTeardownTarget({ database: 'pgg_dev', confirmDatabase: 'pgg_dev', env: { PGG_OWNER_PASSWORD: 'super-secret-owner-password' } });
    } catch (err) {
      expect((err as Error).message).not.toMatch(/super-secret|password/i);
    }
  });
});

describe('export path guard', () => {
  const roots = { repoRoot: REPO, webRoots: [path.join(REPO, 'apps/web')] };
  const dir = (name: string, mode = 0o700) => {
    const d = path.join(scratch, name);
    mkdirSync(d, { recursive: true, mode });
    chmodSync(d, mode);
    return d;
  };
  it('accepts a new file in an existing private directory outside the repository, and returns its real path', () => {
    const d = dir('ok');
    expect(assertExportPath(path.join(d, 'export.json'), roots)).toBe(path.join(realpathSync(d), 'export.json'));
  });
  it('refuses a path inside the repository or the web root, and one that reaches the repository through a symlink', () => {
    expect(refusal(() => assertExportPath(path.join(REPO, 'docs', 'x.json'), roots))).toBe('EXPORT_PATH_IN_REPOSITORY');
    expect(refusal(() => assertExportPath(path.join(REPO, 'apps/web', 'x.json'), roots))).toBe('EXPORT_PATH_IN_REPOSITORY');
    const d = dir('links');
    symlinkSync(path.join(REPO, 'docs'), path.join(d, 'looks-outside'));
    expect(refusal(() => assertExportPath(path.join(d, 'looks-outside', 'x.json'), roots))).toBe('EXPORT_PATH_IN_REPOSITORY');
  });
  it('refuses a path inside any other git working tree', () => {
    const d = dir('other-repo/sub');
    mkdirSync(path.join(scratch, 'other-repo', '.git'));
    expect(refusal(() => assertExportPath(path.join(d, 'x.json'), roots))).toBe('EXPORT_PATH_IN_REPOSITORY');
  });
  it('refuses a missing directory, an existing file, an existing symlink and a world-writable directory', () => {
    expect(refusal(() => assertExportPath(path.join(scratch, 'nope', 'x.json'), roots))).toBe('EXPORT_DIR_MISSING');
    const d = dir('exists');
    writeFileSync(path.join(d, 'taken.json'), 'x');
    expect(refusal(() => assertExportPath(path.join(d, 'taken.json'), roots))).toBe('EXPORT_PATH_EXISTS');
    symlinkSync(path.join(d, 'taken.json'), path.join(d, 'link.json'));
    expect(refusal(() => assertExportPath(path.join(d, 'link.json'), roots))).toBe('EXPORT_PATH_EXISTS');
    const open = dir('open', 0o777);
    expect(refusal(() => assertExportPath(path.join(open, 'x.json'), roots))).toBe('EXPORT_DIR_WORLD_WRITABLE');
    expect(refusal(() => assertExportPath('', roots))).toBe('EXPORT_PATH_REQUIRED');
    expect(refusal(() => assertExportPath(`${d}/..`, roots))).toBe('EXPORT_PATH_EXISTS'); // a directory is never a file to create
    expect(refusal(() => assertExportPath('/', roots))).toBe('EXPORT_PATH_INVALID');
  });
});
describe('export file writer', () => {
  it('writes the whole file with mode 0600, never overwrites, and leaves no temporary file', () => {
    const d = path.join(scratch, 'write');
    mkdirSync(d, { mode: 0o700 });
    const target = path.join(d, 'out.json');
    const written = writeExportFile(target, '{"a":1}\n');
    expect(readFileSync(target, 'utf8')).toBe('{"a":1}\n');
    expect(written.sha256).toBe(createHash('sha256').update('{"a":1}\n').digest('hex'));
    expect(written.bytes).toBe(8);
    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(readdirSync(d)).toEqual(['out.json']);
    expect(refusal(() => writeExportFile(target, 'replacement'))).toBe('EXPORT_WRITE_FAILED');
    expect(readFileSync(target, 'utf8')).toBe('{"a":1}\n'); // untouched
    expect(readdirSync(d)).toEqual(['out.json']);
    written.discard();
    expect(readdirSync(d)).toEqual([]);
  });
});
