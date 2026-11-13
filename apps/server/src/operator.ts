import { readFileSync } from 'node:fs';
import { parseSeed, passwordVarName, seedEnvironment, SeedError } from './seed';
import { dbUrl } from './config/db-urls';
import { createDb } from './db/pool';

// Operator command line. It runs with the operator database role, which the web application never holds.
async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd !== 'seed') {
    console.error('usage: operator.ts seed --config <file>');
    return 2;
  }
  const i = rest.indexOf('--config');
  const file = i >= 0 ? rest[i + 1] : undefined;
  if (!file) {
    console.error('seed requires --config <file>');
    return 2;
  }
  const operatorId = process.env.PGG_OPERATOR_ID;
  if (!operatorId) {
    console.error('PGG_OPERATOR_ID is required: every operator action is attributed to a named operator');
    return 2;
  }
  const documentText = readFileSync(file, 'utf8');
  const cfg = parseSeed(documentText);
  const passwords: Record<string, string> = {};
  for (const a of cfg.accounts) {
    const v = process.env[passwordVarName(a.username)];
    if (v) passwords[a.username] = v;
  }
  const db = createDb(dbUrl('pgg_operator', process.env.PGG_DB_NAME ?? 'pgg_dev'), { max: 2 });
  try {
    const { generation } = await seedEnvironment(db, {
      documentText,
      passwords,
      integrationKey: process.env.INTEGRATION_KEY ?? '',
      operatorId,
    });
    console.log(`seeded environment generation ${generation} (${cfg.accounts.length} accounts)`);
    return 0;
  } catch (err) {
    if (err instanceof SeedError) {
      console.error(`seed refused: ${err.message}`);
      return 1;
    }
    throw err;
  } finally {
    await db.destroy();
  }
}

process.exitCode = await main();
