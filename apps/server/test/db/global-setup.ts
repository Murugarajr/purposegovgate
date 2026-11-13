import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { dbUrl } from '../../src/config/db-urls';
import { createDb } from '../../src/db/pool';
import { migrateUp } from '../../src/db/migrate';
import { MIGRATIONS_DIR } from '../../src/db/migrate-cli';
import { parseSeed, seedEnvironment } from '../../src/seed';
import { REPO_ROOT, TEST_DB_NAME, TEST_ENV_FILE, assertTestDatabaseName, loadClusterEnv } from './test-target';

const rand = (n = 24) => randomBytes(n).toString('base64url');

/** Creates a fresh pgg_test, migrates it and seeds it with random per-run secrets. Never touches pgg_dev. */
export default async function setup() {
  loadClusterEnv();
  assertTestDatabaseName(TEST_DB_NAME);
  const admin = new pg.Client({ connectionString: dbUrl('pgg_owner', 'postgres') });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB_NAME} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB_NAME} OWNER pgg_owner`);
  } finally {
    await admin.end();
  }

  await migrateUp({
    ownerUrl: dbUrl('pgg_owner', TEST_DB_NAME),
    migrationsDir: MIGRATIONS_DIR,
    rolePasswords: { pgg_app: process.env.PGG_APP_PASSWORD, pgg_operator: process.env.PGG_OPERATOR_DB_PASSWORD },
  });

  const secrets = {
    integrationKey: `itk_${rand(32)}`,
    agentInboundKey: rand(32),
    digestKey: rand(32),
    sessionSecret: rand(32),
    handleSecret: rand(32),
    passwords: {} as Record<string, string>,
  };
  const documentText = readFileSync(path.join(REPO_ROOT, 'config', 'governance.seed.json'), 'utf8');
  for (const a of parseSeed(documentText).accounts) secrets.passwords[a.username] = `Tp!${rand(18)}`;

  const operatorDb = createDb(dbUrl('pgg_operator', TEST_DB_NAME), { max: 2 });
  try {
    const { generation } = await seedEnvironment(operatorDb, {
      documentText,
      passwords: secrets.passwords,
      integrationKey: secrets.integrationKey,
      operatorId: 'operator-test',
    });
    mkdirSync(path.dirname(TEST_ENV_FILE), { recursive: true });
    writeFileSync(TEST_ENV_FILE, JSON.stringify({ ...secrets, generation }), { mode: 0o600 });
  } finally {
    await operatorDb.destroy();
  }
}
