// Creates or resets databases in the isolated local cluster. The decision logic is in db-admin-lib.ts, where it is tested with spies.
import { createConnection } from 'node:net';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { AdminRefusal, runDbAdmin } from './db-admin-lib';

const [cmd, nameArg] = process.argv.slice(2);
try {
  process.exitCode = await runDbAdmin({
    cmd,
    nameArg,
    env: process.env,
    deps: {
      makeClient: (connectionString) => new pg.Client({ connectionString }),
      isPortBusy: (port) =>
        new Promise<boolean>((resolve) => {
          const s = createConnection({ host: '127.0.0.1', port }, () => (s.destroy(), resolve(true)));
          s.on('error', () => resolve(false));
        }),
      isProjectLocalCluster: (dir) => realpathSync(dir) === realpathSync(path.resolve('.local/pg/data')),
      log: (m) => console.log(m),
    },
  });
} catch (err) {
  if (err instanceof AdminRefusal) {
    console.error(`db-admin: ${err.message}`);
    process.exitCode = 1;
  } else {
    throw err;
  }
}
