export type DbRole = 'pgg_owner' | 'pgg_app' | 'pgg_operator';

const PASSWORD_VAR: Record<DbRole, string> = {
  pgg_owner: 'PGG_OWNER_PASSWORD',
  pgg_app: 'PGG_APP_PASSWORD',
  pgg_operator: 'PGG_OPERATOR_DB_PASSWORD',
};

/** Builds a connection URL for the isolated local cluster from PGG_* variables. The password is never logged. */
export function dbUrl(role: DbRole, dbName: string, env: NodeJS.ProcessEnv = process.env): string {
  const password = env[PASSWORD_VAR[role]];
  if (!password) throw new Error(`${PASSWORD_VAR[role]} is not set (run \`npm run gen:secrets\`)`);
  const host = env.PGG_DB_HOST ?? '127.0.0.1';
  const port = env.PGG_DB_PORT ?? '55432';
  return `postgres://${role}:${encodeURIComponent(password)}@${host}:${port}/${dbName}`;
}

export const SAFE_DB_NAME = /^[a-z][a-z0-9_]{2,40}$/;
/** Destructive helpers may only touch databases with these suffixes. */
export const DISPOSABLE_DB_NAME = /_(dev|test|e2e|migrate_check)$/;

/** The only database the dev reset may ever touch. */
export const DEV_RESET_TARGET = { host: '127.0.0.1', port: '55432', name: 'pgg_dev' } as const;

/**
 * Refuses a development reset unless every setting that could decide the target resolves to exactly the isolated local cluster
 * on 127.0.0.1:55432, database pgg_dev. An inherited DATABASE_URL that points anywhere else is a refusal, not something to
 * override silently. The cluster itself is also verified by its data directory (see scripts/db-admin.ts).
 */
export function assertIsolatedDevTarget(env: NodeJS.ProcessEnv = process.env): void {
  const host = env.PGG_DB_HOST ?? DEV_RESET_TARGET.host;
  const port = env.PGG_DB_PORT ?? DEV_RESET_TARGET.port;
  const name = env.PGG_DB_NAME ?? DEV_RESET_TARGET.name;
  const resolved = `${host}:${port}/${name}`;
  const expected = `${DEV_RESET_TARGET.host}:${DEV_RESET_TARGET.port}/${DEV_RESET_TARGET.name}`;
  if (resolved !== expected) throw new Error(`refusing to reset: the configuration resolves to ${resolved}, not ${expected}`);
  if (env.DATABASE_URL) {
    let u: URL;
    try {
      u = new URL(env.DATABASE_URL);
    } catch {
      throw new Error('refusing to reset: DATABASE_URL is set and is not a valid URL');
    }
    const viaUrl = `${u.hostname}:${u.port || '5432'}${u.pathname}`;
    if (viaUrl !== expected) throw new Error(`refusing to reset: DATABASE_URL resolves to ${viaUrl}, not ${expected}`);
  }
}
