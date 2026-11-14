// The decision logic of scripts/db-admin.ts, with every side effect passed in. That is what lets the tests prove, with spies and
// without touching any real database, that an invalid target is refused BEFORE any connection is opened and before anything
// destructive is attempted.
import { assertIsolatedDevTarget, dbUrl, DISPOSABLE_DB_NAME, SAFE_DB_NAME } from '../apps/server/src/config/db-urls';

export interface AdminClient {
  connect(): Promise<unknown>;
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
  end(): Promise<unknown>;
}

export interface AdminDeps {
  /** Builds a client for a connection string. Nothing connects until `connect()` is called. */
  makeClient: (connectionString: string) => AdminClient;
  /** True when something accepts connections on that local port. It must not open a database connection. */
  isPortBusy: (port: number) => Promise<boolean>;
  /** True when the reported data directory is the project-local cluster. */
  isProjectLocalCluster: (dataDirectory: string) => boolean;
  log: (message: string) => void;
}

export class AdminRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdminRefusal';
  }
}

/**
 * `create` and `reset-dev` for the isolated local cluster. Returns an exit code and throws AdminRefusal when it refuses.
 *
 * reset-dev order, each step before the next, and nothing destructive before the last:
 *   1. the name is safe and is exactly pgg_dev
 *   2. every setting that could decide the target resolves to 127.0.0.1:55432/pgg_dev (pure checks, no I/O)
 *   3. nothing is listening on the server or agent port
 *   4. only now is a connection opened, and the server must report the project-local data directory
 *   5. DROP and CREATE
 */
export async function runDbAdmin(args: { cmd?: string; nameArg?: string; env: NodeJS.ProcessEnv; deps: AdminDeps }): Promise<number> {
  const { cmd, env, deps } = args;
  const name = args.nameArg ?? env.PGG_DB_NAME ?? 'pgg_dev';
  if (!SAFE_DB_NAME.test(name)) throw new AdminRefusal(`unsafe database name: ${name}`);

  if (cmd === 'reset-dev') {
    if (name !== 'pgg_dev') throw new AdminRefusal(`refusing to reset ${name}: the dev reset only ever touches pgg_dev (tests recreate their own databases)`);
    if (!DISPOSABLE_DB_NAME.test(name)) throw new AdminRefusal(`refusing to reset ${name}: only *_dev, *_test, *_e2e databases`);
    try {
      assertIsolatedDevTarget({ ...env, PGG_DB_NAME: name }); // the NAME being reset, not only the environment's
    } catch (err) {
      throw new AdminRefusal((err as Error).message);
    }
    for (const port of [env.SERVER_PORT ?? '4000', env.AGENT_PORT ?? '4100']) {
      if (await deps.isPortBusy(Number(port))) throw new AdminRefusal(`refusing to reset: something is listening on port ${port}. Stop the server and the agent first.`);
    }
  } else if (cmd !== 'create') {
    deps.log('usage: db-admin.ts create|reset-dev [name]');
    return 2;
  }

  const admin = deps.makeClient(dbUrl('pgg_owner', 'postgres', env));
  await admin.connect();
  try {
    if (cmd === 'create') {
      if ((await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount === 1) deps.log(`${name} already exists`);
      else {
        await admin.query(`CREATE DATABASE ${name} OWNER pgg_owner`);
        deps.log(`created ${name}`);
      }
      return 0;
    }
    const dir = (await admin.query('SHOW data_directory')).rows[0]?.data_directory as string | undefined;
    if (!dir || !deps.isProjectLocalCluster(dir)) {
      throw new AdminRefusal('refusing to reset: the server on this port is not the project-local cluster');
    }
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name} OWNER pgg_owner`);
    deps.log(`reset ${name} (empty; run db:migrate and seed)`);
    return 0;
  } finally {
    await admin.end();
  }
}
