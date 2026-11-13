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
