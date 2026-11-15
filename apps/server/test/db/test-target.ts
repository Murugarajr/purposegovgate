import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TEST_DB_NAME = 'pgg_test';
/** The second disposable database: the only one `reset teardown` may be pointed at by a test. */
export const RESET_CHECK_DB_NAME = 'pgg_reset_check';
export const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
export const TEST_ENV_FILE = path.join(REPO_ROOT, '.local', 'test-env.json');

/** Only a database named exactly like this may be reset, migrated by tests, or have its privileges changed. */
export function assertTestDatabaseName(name: string): void {
  if (name !== TEST_DB_NAME) throw new Error(`refusing to operate on "${name}": automated tests may only use ${TEST_DB_NAME}`);
}

/** The databases a harness may be started against: pgg_test, and pgg_reset_check for the reset tests. Never pgg_dev. */
export function assertHarnessDatabaseName(name: string): void {
  if (name !== TEST_DB_NAME && name !== RESET_CHECK_DB_NAME) throw new Error(`refusing to operate on "${name}": tests may only use ${TEST_DB_NAME} or ${RESET_CHECK_DB_NAME}`);
}
/** Loads cluster settings (host, port, role passwords) from .env without ever reading a database name from it. */
export function loadClusterEnv(): void {
  const envFile = path.join(REPO_ROOT, '.env');
  if (existsSync(envFile) && !process.env.PGG_APP_PASSWORD) process.loadEnvFile(envFile);
  // The tests must never inherit the development database name or a full DATABASE_URL.
  process.env.PGG_DB_NAME = TEST_DB_NAME;
  delete process.env.DATABASE_URL;
  const host = process.env.PGG_DB_HOST ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost') throw new Error('tests only run against a local database cluster');
}
