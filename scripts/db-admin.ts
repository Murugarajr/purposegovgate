// Creates or resets databases in the isolated local cluster. Destructive actions refuse non-disposable names.
import pg from 'pg';
import { createConnection } from 'node:net';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { assertIsolatedDevTarget, dbUrl, DISPOSABLE_DB_NAME, SAFE_DB_NAME } from '../apps/server/src/config/db-urls';

const [cmd, nameArg] = process.argv.slice(2);
const name = nameArg ?? process.env.PGG_DB_NAME ?? 'pgg_dev';
if (!SAFE_DB_NAME.test(name)) throw new Error(`unsafe database name: ${name}`);

// The target checks run BEFORE any connection is opened, so a wrong configuration never even reaches another server.
if (cmd === 'reset-dev') {
  if (name !== 'pgg_dev') throw new Error(`refusing to reset ${name}: the dev reset only ever touches pgg_dev (tests recreate their own databases)`);
  assertIsolatedDevTarget({ ...process.env, PGG_DB_NAME: name }); // the NAME being reset, not just the environment's
}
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
    // S2 closeout rule: the only reset is pgg_dev on the isolated project-local cluster, with the services stopped first.
    const dir = (await admin.query('SHOW data_directory')).rows[0].data_directory as string;
    const expectedDir = realpathSync(path.resolve('.local/pg/data'));
    if (realpathSync(dir) !== expectedDir) throw new Error(`refusing to reset: the server on this port is not the project-local cluster (${dir})`);
    for (const port of [process.env.SERVER_PORT ?? '4000', process.env.AGENT_PORT ?? '4100']) {
      const busy = await new Promise<boolean>((resolve) => {
        const s = createConnection({ host: '127.0.0.1', port: Number(port) }, () => (s.destroy(), resolve(true)));
        s.on('error', () => resolve(false));
      });
      if (busy) throw new Error(`refusing to reset: something is listening on port ${port}. Stop the server and the agent first.`);
    }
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
