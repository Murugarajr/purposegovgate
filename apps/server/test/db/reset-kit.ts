import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { dbUrl } from '../../src/config/db-urls';
import { createDb, type Db } from '../../src/db/pool';
import { migrateUp } from '../../src/db/migrate';
import { MIGRATIONS_DIR } from '../../src/db/migrate-cli';
import { parseSeed, passwordVarName, seedEnvironment } from '../../src/seed';
import { startHarness, type Harness, type TestSecrets } from './harness';
import type { AppDeps } from '../../src/app';
import { REPO_ROOT, RESET_CHECK_DB_NAME, loadClusterEnv } from './test-target';
// Helpers for the reset tests (task 27.2): the disposable database `pgg_reset_check`, created and dropped here, never `pgg_dev` and never `pgg_test`. Every destructive statement in this file is
// guarded by the exact name. The operator commands under test run against it with the real roles.
export const OPERATOR_ID = 'reset-test-operator';
const guard = (name: string) => {
  if (name !== RESET_CHECK_DB_NAME) throw new Error(`refusing to touch ${name}: only ${RESET_CHECK_DB_NAME} may be created or dropped by the reset tests`);
};
const rand = (n = 24) => randomBytes(n).toString('base64url');
async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: dbUrl('pgg_owner', 'postgres') });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
export const SEED_FILE = path.join(REPO_ROOT, 'config', 'governance.seed.json');

export interface ResetEnv {
  secrets: TestSecrets;
  /** Environment for a spawned operator process or a library call: the reset database, the seed secrets, the operator identity. Contains secrets: never print it. */
  env: NodeJS.ProcessEnv;
  operator: Db;
  owner: <T = unknown>(text: string, params?: unknown[]) => Promise<T[]>;
  /** Re-reads the generation after a teardown. */
  refreshGeneration: () => Promise<string>;
  harness: (extra?: Partial<AppDeps>) => Promise<Harness>;
  /** Drops the database. */
  drop: () => Promise<void>;
}

/** Creates a fresh `pgg_reset_check`, migrates it, and seeds it with random secrets. */
export async function createResetCheckEnv(): Promise<ResetEnv> {
  loadClusterEnv();
  guard(RESET_CHECK_DB_NAME);
  await admin(async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${RESET_CHECK_DB_NAME} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${RESET_CHECK_DB_NAME} OWNER pgg_owner`);
  });
  await migrateUp({
    ownerUrl: dbUrl('pgg_owner', RESET_CHECK_DB_NAME),
    migrationsDir: MIGRATIONS_DIR,
    rolePasswords: { pgg_app: process.env.PGG_APP_PASSWORD, pgg_operator: process.env.PGG_OPERATOR_DB_PASSWORD },
  });
  const documentText = readFileSync(SEED_FILE, 'utf8');
  const secrets: TestSecrets = {
    integrationKey: `itk_${rand(32)}`,
    agentInboundKey: rand(32),
    digestKey: rand(32),
    sessionSecret: rand(32),
    handleSecret: rand(32),
    passwords: {},
    generation: '',
  };
  for (const a of parseSeed(documentText).accounts) secrets.passwords[a.username] = `Tp!${rand(18)}`;
  const operator = createDb(dbUrl('pgg_operator', RESET_CHECK_DB_NAME), { max: 4 });
  secrets.generation = (await seedEnvironment(operator, { documentText, passwords: secrets.passwords, integrationKey: secrets.integrationKey, operatorId: 'operator-test' })).generation;

  const env: NodeJS.ProcessEnv = { ...process.env, PGG_DB_NAME: RESET_CHECK_DB_NAME, PGG_OPERATOR_ID: OPERATOR_ID, INTEGRATION_KEY: secrets.integrationKey };
  delete env.DATABASE_URL;
  delete env.PGG_RESET_ALLOWED_DATABASES;
  for (const [user, pw] of Object.entries(secrets.passwords)) env[passwordVarName(user)] = pw;

  const owner: ResetEnv['owner'] = async (text, params = []) => {
    guard(RESET_CHECK_DB_NAME);
    const c = new pg.Client({ connectionString: dbUrl('pgg_owner', RESET_CHECK_DB_NAME) });
    await c.connect();
    try {
      await c.query('SET search_path TO pgg');
      return (await c.query(text, params)).rows as never[];
    } finally {
      await c.end();
    }
  };
  return {
    secrets,
    env,
    operator,
    owner,
    refreshGeneration: async () => {
      secrets.generation = (await owner<{ environment_generation: string }>('select environment_generation from system_state'))[0]!.environment_generation;
      return secrets.generation;
    },
    harness: (extra = {}) => startHarness(extra, {}, { database: RESET_CHECK_DB_NAME, secrets }),
    drop: async () => {
      guard(RESET_CHECK_DB_NAME);
      await operator.destroy().catch(() => undefined);
      await admin((c) => c.query(`DROP DATABASE IF EXISTS ${RESET_CHECK_DB_NAME} WITH (FORCE)`));
    },
  };
}
