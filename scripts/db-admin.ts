// Creates or resets databases in the isolated local cluster. Destructive actions refuse non-disposable names.
import pg from 'pg';
import { dbUrl, DISPOSABLE_DB_NAME, SAFE_DB_NAME } from '../apps/server/src/config/db-urls';

const [cmd, nameArg] = process.argv.slice(2);
const name = nameArg ?? process.env.PGG_DB_NAME ?? 'pgg_dev';
if (!SAFE_DB_NAME.test(name)) throw new Error(`unsafe database name: ${name}`);

const admin = new pg.Client({ connectionString: dbUrl('pgg_owner', 'postgres') });
await admin.connect();
try {
  const exists = async () =>
    (await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount === 1;
  if (cmd === 'create') {
    if (await exists()) console.log(`${name} already exists`);
    else {
      await admin.query(`CREATE DATABASE ${name} OWNER pgg_owner`);
      console.log(`created ${name}`);
    }
  } else if (cmd === 'reset-dev') {
    if (!DISPOSABLE_DB_NAME.test(name)) throw new Error(`refusing to reset ${name}: only *_dev, *_test, *_e2e databases`);
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name} OWNER pgg_owner`);
    console.log(`reset ${name} (empty; run db:migrate and seed)`);
  } else {
    console.error('usage: db-admin.ts create|reset-dev [name]');
    process.exit(2);
  }
} finally {
  await admin.end();
}
