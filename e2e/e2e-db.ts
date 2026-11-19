/**
 * The one place the e2e helpers decide how to reach the e2e database. The destination is fixed: host 127.0.0.1, database pgg_e2e, role pgg_owner.
 * Only the port and the owner password are configurable, and each is read from the process environment first and the git-ignored .env second.
 * That is the same precedence scripts/e2e-servers.ts gets from process.loadEnvFile, which never overrides a variable that is already set
 * (CI sets PGG_DB_PORT in the workflow and generates a different .env). It takes no URL and no database name, and it never prints a value.
 */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

export function e2eOwnerUrl(fileEnv: Record<string, string>, processEnv: NodeJS.ProcessEnv): string {
  const password = processEnv.PGG_OWNER_PASSWORD ?? fileEnv.PGG_OWNER_PASSWORD;
  if (!password) throw new Error('PGG_OWNER_PASSWORD is not set (run `npm run gen:secrets`)');
  const port = processEnv.PGG_DB_PORT ?? fileEnv.PGG_DB_PORT ?? '55432';
  return `postgres://pgg_owner:${encodeURIComponent(password)}@127.0.0.1:${port}/pgg_e2e`;
}
