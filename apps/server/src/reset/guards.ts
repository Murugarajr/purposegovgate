import { lstatSync, realpathSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { SAFE_DB_NAME } from '../config/db-urls';
// The two guards of the destructive reset commands (task 27.2, S6 amendment 1 and design 8.2): which database `reset teardown` may ever drop, and where `reset export` may write.
// Both are pure decisions over their inputs, so they are tested without a database.

/** A refusal the operator can act on. `code` is stable; `message` never contains a secret. */
export class ResetRefused extends Error {
  constructor(readonly code: string, message: string, readonly detail?: unknown) {
    super(message);
    this.name = 'ResetRefused';
  }
}

/** The disposable database of the reset tests. It is the only built-in target of `reset teardown`. */
export const BUILT_IN_TEARDOWN_TARGETS: readonly string[] = ['pgg_reset_check'];
/** Never a teardown target, even when named in the allow-list variable and even when confirmed. */
export const NEVER_TEARDOWN: readonly string[] = ['pgg_dev', 'pgg_test', 'pgg_e2e', 'postgres', 'template0', 'template1'];
export const ALLOWED_DATABASES_VAR = 'PGG_RESET_ALLOWED_DATABASES';

/** The built-in target plus the names the HOST environment adds. A listed name that is never-teardown or not a plain database name is dropped here and refused at use. */
export function teardownAllowList(env: NodeJS.ProcessEnv = process.env): string[] {
  const extra = (env[ALLOWED_DATABASES_VAR] ?? '').split(',').map((s) => s.trim()).filter((s) => s.length > 0);
  return [...new Set([...BUILT_IN_TEARDOWN_TARGETS, ...extra])].filter((n) => SAFE_DB_NAME.test(n) && !NEVER_TEARDOWN.includes(n));
}

/**
 * Decides whether `database` may be torn down. The order matters: the never list first (nothing overrides it), then the allow-list, then the operator's exact confirmation of the name.
 * `database` is the one the connection resolves to; there is no flag that names another target.
 */
export function assertTeardownTarget(input: { database: string; confirmDatabase: string | undefined; env?: NodeJS.ProcessEnv }): void {
  const { database, confirmDatabase } = input;
  if (NEVER_TEARDOWN.includes(database)) {
    throw new ResetRefused('TEARDOWN_TARGET_PROTECTED', `refused: ${database} is never a teardown target (${NEVER_TEARDOWN.join(', ')})`);
  }
  if (!SAFE_DB_NAME.test(database) || !teardownAllowList(input.env).includes(database)) {
    throw new ResetRefused('TEARDOWN_TARGET_NOT_ALLOWED', `refused: ${database} is not on the teardown allow-list (built-in: ${BUILT_IN_TEARDOWN_TARGETS.join(', ')}; add a disposable database with ${ALLOWED_DATABASES_VAR} in the host environment)`);
  }
  if (confirmDatabase === undefined || confirmDatabase === '') {
    throw new ResetRefused('TEARDOWN_CONFIRMATION_REQUIRED', `refused: pass --confirm-database ${database} to confirm the exact target`);
  }
  if (confirmDatabase !== database) {
    throw new ResetRefused('TEARDOWN_CONFIRMATION_MISMATCH', 'refused: --confirm-database does not match the database this command is connected to');
  }
}

const isInside = (child: string, parent: string): boolean => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

export interface ExportRoots {
  /** The repository checkout. */
  repoRoot: string;
  /** Directories the web application serves or builds into. */
  webRoots: string[];
}

/**
 * Validates the destination of `reset export` and returns the real path to write. The file must not exist, its directory must already exist, and its REAL location (symlinks resolved) must
 * be outside the repository, outside every web root, and outside any other git working tree. A directory anyone can write to without the sticky bit is refused: another user could swap the file.
 */
export function assertExportPath(requested: string, roots: ExportRoots): string {
  if (!requested) throw new ResetRefused('EXPORT_PATH_REQUIRED', 'reset export requires --out <path>');
  const resolved = path.resolve(requested);
  const base = path.basename(resolved);
  if (base === '') throw new ResetRefused('EXPORT_PATH_INVALID', 'the export path must name a file');
  let realParent: string;
  try {
    realParent = realpathSync(path.dirname(resolved));
  } catch {
    throw new ResetRefused('EXPORT_DIR_MISSING', 'the export directory does not exist; create it first (it is never created for you)');
  }
  if (!statSync(realParent).isDirectory()) throw new ResetRefused('EXPORT_PATH_INVALID', 'the export directory is not a directory');
  const target = path.join(realParent, base);
  const protectedRoots = [roots.repoRoot, ...roots.webRoots].flatMap((r) => {
    try {
      return [realpathSync(r)];
    } catch {
      return [path.resolve(r)];
    }
  });
  if (protectedRoots.some((r) => isInside(target, r))) {
    throw new ResetRefused('EXPORT_PATH_IN_REPOSITORY', 'refused: the export path is inside the repository or the web root. Choose a directory outside both, with access limited to you');
  }
  for (let dir = realParent; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, '.git'))) throw new ResetRefused('EXPORT_PATH_IN_REPOSITORY', 'refused: the export path is inside a git working tree');
    if (path.dirname(dir) === dir) break;
  }
  const mode = statSync(realParent).mode;
  if ((mode & 0o002) !== 0 && (mode & 0o1000) === 0) {
    throw new ResetRefused('EXPORT_DIR_WORLD_WRITABLE', 'refused: the export directory is writable by everyone. Use a directory only you can write to');
  }
  try {
    lstatSync(target);
    throw new ResetRefused('EXPORT_PATH_EXISTS', 'refused: the export file already exists; an export never overwrites');
  } catch (err) {
    if (err instanceof ResetRefused) throw err;
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new ResetRefused('EXPORT_PATH_INVALID', 'the export path cannot be inspected');
  }
  return target;
}
