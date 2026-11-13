import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

export interface MigrateOptions {
  /** Owner (superuser) connection URL for the target database. Used for migrations only. */
  ownerUrl: string;
  migrationsDir: string;
  /** Applied after `up` so no password ever lives in a SQL file. */
  rolePasswords?: { pgg_app?: string; pgg_operator?: string };
}

interface MigrationFile {
  version: string;
  up: string;
  down: string;
}

export function readMigrations(dir: string): MigrationFile[] {
  const versions = readdirSync(dir)
    .map((f) => /^(\d{4}_[a-z0-9_]+)\.up\.sql$/.exec(f)?.[1])
    .filter((v): v is string => !!v)
    .sort();
  return versions.map((version) => ({
    version,
    up: readFileSync(path.join(dir, `${version}.up.sql`), 'utf8'),
    down: readFileSync(path.join(dir, `${version}.down.sql`), 'utf8'),
  }));
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('CREATE SCHEMA IF NOT EXISTS pgg');
    await client.query('SET search_path TO pgg');
    await client.query(
      'CREATE TABLE IF NOT EXISTS pgg.schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function applied(c: pg.Client): Promise<string[]> {
  const r = await c.query<{ version: string }>('SELECT version FROM pgg.schema_migrations ORDER BY version');
  return r.rows.map((x) => x.version);
}

export async function migrateUp(opts: MigrateOptions): Promise<string[]> {
  const files = readMigrations(opts.migrationsDir);
  return withClient(opts.ownerUrl, async (c) => {
    const done = new Set(await applied(c));
    const ran: string[] = [];
    for (const m of files) {
      if (done.has(m.version)) continue;
      await c.query('BEGIN');
      try {
        await c.query(m.up);
        await c.query('INSERT INTO pgg.schema_migrations (version) VALUES ($1)', [m.version]);
        await c.query('COMMIT');
      } catch (err) {
        await c.query('ROLLBACK');
        throw new Error(`migration ${m.version} failed: ${(err as Error).message}`, { cause: err });
      }
      ran.push(m.version);
    }
    for (const [role, password] of Object.entries(opts.rolePasswords ?? {})) {
      if (password) await c.query(`ALTER ROLE ${role} PASSWORD ${c.escapeLiteral(password)}`);
    }
    return ran;
  });
}

/** Reverts the latest migration, or every migration when `all` is set. Returns the reverted versions. */
export async function migrateDown(opts: MigrateOptions, { all }: { all: boolean }): Promise<string[]> {
  const files = new Map(readMigrations(opts.migrationsDir).map((m) => [m.version, m]));
  return withClient(opts.ownerUrl, async (c) => {
    const done = (await applied(c)).reverse();
    const reverted: string[] = [];
    for (const version of done) {
      const m = files.get(version);
      if (!m) throw new Error(`applied migration ${version} has no file`);
      await c.query('BEGIN');
      try {
        await c.query(m.down);
        await c.query('DELETE FROM pgg.schema_migrations WHERE version = $1', [version]);
        await c.query('COMMIT');
      } catch (err) {
        await c.query('ROLLBACK');
        throw new Error(`down migration ${version} failed: ${(err as Error).message}`, { cause: err });
      }
      reverted.push(version);
      if (!all) break;
    }
    return reverted;
  });
}

export async function migrationStatus(opts: MigrateOptions): Promise<{ applied: string[]; pending: string[] }> {
  const files = readMigrations(opts.migrationsDir).map((m) => m.version);
  return withClient(opts.ownerUrl, async (c) => {
    const done = await applied(c);
    return { applied: done, pending: files.filter((v) => !done.includes(v)) };
  });
}
