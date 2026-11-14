import { describe, expect, it, vi } from 'vitest';
import { AdminRefusal, runDbAdmin, type AdminClient, type AdminDeps } from '../../../../scripts/db-admin-lib';

// TOOLING SAFETY DEFECT, FIXED (S2 closeout). An earlier reset-dev checked the database name from the environment instead of the
// name given on the command line, so `reset-dev pgg_test` ran and reset pgg_test. It also contacted a wrong port before checking
// it. These tests pin the fix using spies only: they never open a connection to any real database, and never reset anything.

const GOOD: NodeJS.ProcessEnv = { PGG_DB_HOST: '127.0.0.1', PGG_DB_PORT: '55432', PGG_DB_NAME: 'pgg_dev', PGG_OWNER_PASSWORD: 'unit-test-owner-pw' }; // check-secrets:allow deliberate fake value

function spies(opts: { dataDir?: string; busyPorts?: number[]; local?: boolean } = {}) {
  const queries: string[] = [];
  const client: AdminClient = {
    connect: vi.fn(async () => undefined),
    query: vi.fn(async (text: string) => {
      queries.push(text);
      if (/SHOW data_directory/i.test(text)) return { rows: [{ data_directory: opts.dataDir ?? '/project/.local/pg/data' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }),
    end: vi.fn(async () => undefined),
  };
  const deps = {
    makeClient: vi.fn(() => client),
    isPortBusy: vi.fn(async (port: number) => (opts.busyPorts ?? []).includes(port)),
    isProjectLocalCluster: vi.fn(() => opts.local ?? true),
    log: vi.fn(),
  } satisfies AdminDeps;
  return { client, deps, queries };
}
const destructive = (queries: string[]) => queries.filter((q) => /^\s*(DROP|CREATE|TRUNCATE|DELETE|ALTER)/i.test(q));

/** Runs and asserts the refusal happened with NO connection attempt, NO port probe, and NO destructive statement. */
async function expectRefusedBeforeAnything(env: NodeJS.ProcessEnv, nameArg?: string, message?: RegExp) {
  const s = spies();
  await expect(runDbAdmin({ cmd: 'reset-dev', nameArg, env, deps: s.deps })).rejects.toBeInstanceOf(AdminRefusal);
  if (message) await expect(runDbAdmin({ cmd: 'reset-dev', nameArg, env, deps: spies().deps })).rejects.toThrow(message);
  expect(s.deps.makeClient, 'a client was created').not.toHaveBeenCalled();
  expect(s.client.connect, 'a connection was opened').not.toHaveBeenCalled();
  expect(s.client.query, 'a query was issued').not.toHaveBeenCalled();
  expect(s.deps.isPortBusy, 'a port was probed').not.toHaveBeenCalled();
  expect(destructive(s.queries)).toEqual([]);
}

describe('positive control: a valid target is the only thing that proceeds', () => {
  it('resets exactly pgg_dev, in order: probe ports, connect, verify the cluster, DROP, CREATE', async () => {
    const s = spies();
    const code = await runDbAdmin({ cmd: 'reset-dev', env: GOOD, deps: s.deps });
    expect(code).toBe(0);
    expect(s.deps.isPortBusy).toHaveBeenCalledWith(4000);
    expect(s.deps.isPortBusy).toHaveBeenCalledWith(4100);
    expect(s.deps.makeClient).toHaveBeenCalledTimes(1);
    expect(s.queries).toEqual(['SHOW data_directory', 'DROP DATABASE IF EXISTS pgg_dev WITH (FORCE)', 'CREATE DATABASE pgg_dev OWNER pgg_owner']);
    expect(s.client.end).toHaveBeenCalledTimes(1);
    // the connection string goes to the maintenance database of the isolated cluster, built from the PGG_* settings
    const cs = String((s.deps.makeClient as ReturnType<typeof vi.fn>).mock.calls[0]![0]);
    expect(cs).toMatch(/@127\.0\.0\.1:55432\/postgres$/);
  });
});

describe('invalid database names are refused before any connection', () => {
  it.each(['pgg_test', 'pgg_e2e', 'pgg_prod', 'postgres', 'template1', 'pgg_dev2', 'pgg_devx', 'PGG_DEV', 'pgg-dev', 'pgg_dev;drop database x', 'pgg_dev --', '../pgg_dev', '', ' pgg_dev', 'pgg_dev '])(
    'name %j',
    async (name) => {
      await expectRefusedBeforeAnything(GOOD, name);
    },
  );

  it('a database name taken from the environment is refused too, when it is not pgg_dev', async () => {
    for (const envName of ['pgg_test', 'pgg_e2e', 'pgg_prod', 'other']) await expectRefusedBeforeAnything({ ...GOOD, PGG_DB_NAME: envName });
  });

  it('the name given on the command line cannot be smuggled past an environment that says pgg_dev', async () => {
    await expectRefusedBeforeAnything({ ...GOOD, PGG_DB_NAME: 'pgg_dev' }, 'pgg_test', /only ever touches pgg_dev/);
  });
});

describe('invalid ports and hosts are refused before any connection', () => {
  it.each([['5432'], ['55433'], ['5433'], ['0'], ['abc'], [''], ['55432 '], ['055432'], ['55432;x'], ['-1']])('port %j', async (port) => {
    await expectRefusedBeforeAnything({ ...GOOD, PGG_DB_PORT: port });
  });

  it.each([['localhost'], ['::1'], ['0.0.0.0'], ['127.0.0.2'], ['db.example.test'], ['10.0.0.5'], ['127.0.0.1 '], ['']])('host %j', async (host) => {
    await expectRefusedBeforeAnything({ ...GOOD, PGG_DB_HOST: host });
  });
});

describe('connection overrides are refused before any connection', () => {
  const same = 'postgres://pgg_app:unit-test-pw@127.0.0.1:55432/pgg_dev'; // check-secrets:allow deliberate fake value
  it.each([
    ['another host', 'postgres://u:p@db.example.test:55432/pgg_dev'],
    ['another port (a system PostgreSQL)', 'postgres://u:p@127.0.0.1:5432/pgg_dev'],
    ['another database', 'postgres://u:p@127.0.0.1:55432/pgg_test'],
    ['the maintenance database', 'postgres://u:p@127.0.0.1:55432/postgres'],
    ['no database', 'postgres://u:p@127.0.0.1:55432'],
    ['a different port that merely contains the digits', 'postgres://u:p@127.0.0.1:554321/pgg_dev'],
    ['a malformed value', 'not a url'],
    ['a socket path', 'postgres:///pgg_dev?host=/var/run/postgresql'],
  ])('DATABASE_URL pointing at %s', async (_name, url) => {
    await expectRefusedBeforeAnything({ ...GOOD, DATABASE_URL: url });
  });

  it.each([
    ['PGHOST', 'db.example.test'], ['PGHOST', 'localhost'], ['PGPORT', '5432'], ['PGPORT', '55433'], ['PGDATABASE', 'pgg_test'], ['PGDATABASE', 'postgres'],
    ['PGSERVICE', 'anything'], ['PGSERVICEFILE', '/tmp/x'],
  ])('libpq override %s=%s', async (variable, value) => {
    await expectRefusedBeforeAnything({ ...GOOD, [variable]: value });
  });

  it('an override that names the very same target is tolerated, and still resets only that target', async () => {
    const s = spies();
    expect(await runDbAdmin({ cmd: 'reset-dev', env: { ...GOOD, DATABASE_URL: same, PGHOST: '127.0.0.1', PGPORT: '55432', PGDATABASE: 'pgg_dev' }, deps: s.deps })).toBe(0);
    expect(destructive(s.queries)).toEqual(['DROP DATABASE IF EXISTS pgg_dev WITH (FORCE)', 'CREATE DATABASE pgg_dev OWNER pgg_owner']);
  });

  it('a refusal never echoes a password from the offending URL', async () => {
    const msgs: string[] = [];
    for (const url of ['postgres://pgg_app:hunter2-secret@evil.test:55432/pgg_dev', 'postgres://pgg_app:hunter2-secret@127.0.0.1:55432/pgg_test']) {
      try {
        await runDbAdmin({ cmd: 'reset-dev', env: { ...GOOD, DATABASE_URL: url }, deps: spies().deps });
      } catch (e) {
        msgs.push((e as Error).message);
      }
    }
    expect(msgs).toHaveLength(2);
    expect(msgs.join('\n')).not.toContain('hunter2-secret');
  });
});

describe('later guards still refuse before anything destructive', () => {
  it('a running server or agent: ports are probed, no connection is opened, nothing is dropped', async () => {
    for (const busy of [4000, 4100]) {
      const s = spies({ busyPorts: [busy] });
      await expect(runDbAdmin({ cmd: 'reset-dev', env: GOOD, deps: s.deps })).rejects.toThrow(/something is listening/);
      expect(s.deps.makeClient).not.toHaveBeenCalled();
      expect(s.client.connect).not.toHaveBeenCalled();
      expect(destructive(s.queries)).toEqual([]);
    }
  });

  it('custom service ports are honoured by the probe', async () => {
    const s = spies({ busyPorts: [4999] });
    await expect(runDbAdmin({ cmd: 'reset-dev', env: { ...GOOD, SERVER_PORT: '4999' }, deps: s.deps })).rejects.toThrow(/listening on port 4999/);
    expect(s.client.connect).not.toHaveBeenCalled();
  });

  it('a server that is not the project-local cluster: it connected only to ask, and then nothing destructive ran', async () => {
    const s = spies({ local: false, dataDir: '/usr/local/var/postgresql@17' });
    await expect(runDbAdmin({ cmd: 'reset-dev', env: GOOD, deps: s.deps })).rejects.toThrow(/not the project-local cluster/);
    expect(s.queries).toEqual(['SHOW data_directory']);
    expect(destructive(s.queries)).toEqual([]);
    expect(s.client.end).toHaveBeenCalledTimes(1); // the connection is closed even on refusal
  });

  it('an unreadable data directory is a refusal, not a pass', async () => {
    const s = spies();
    (s.client.query as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => ({ rows: [], rowCount: 0 }));
    await expect(runDbAdmin({ cmd: 'reset-dev', env: GOOD, deps: s.deps })).rejects.toThrow(/not the project-local cluster/);
    expect(destructive(s.queries)).toEqual([]);
  });
});

describe('the other commands cannot reach the reset path', () => {
  it('an unknown command does nothing and connects to nothing', async () => {
    for (const cmd of [undefined, '', 'drop', 'reset', 'reset-test', 'reset-dev;x', 'RESET-DEV']) {
      const s = spies();
      expect(await runDbAdmin({ cmd, env: GOOD, deps: s.deps })).toBe(2);
      expect(s.deps.makeClient).not.toHaveBeenCalled();
    }
  });

  it('`create` never issues DROP, and refuses an unsafe name before connecting', async () => {
    const s = spies();
    await runDbAdmin({ cmd: 'create', nameArg: 'pgg_extra', env: GOOD, deps: s.deps });
    expect(s.queries.some((q) => /DROP/i.test(q))).toBe(false);
    const u = spies();
    await expect(runDbAdmin({ cmd: 'create', nameArg: 'pgg; drop database pgg_dev', env: GOOD, deps: u.deps })).rejects.toBeInstanceOf(AdminRefusal);
    expect(u.deps.makeClient).not.toHaveBeenCalled();
  });
});
