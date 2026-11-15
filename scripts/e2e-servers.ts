// Starts an isolated stack for Playwright: its own database (pgg_e2e), random per-run secrets, the server and the agent.
// It never touches pgg_dev or pgg_test, and the secrets live only in .local/ (git-ignored) and in child process memory.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { dbUrl, DISPOSABLE_DB_NAME } from '../apps/server/src/config/db-urls';
import { migrateUp } from '../apps/server/src/db/migrate';
import { MIGRATIONS_DIR } from '../apps/server/src/db/migrate-cli';
import { createDb } from '../apps/server/src/db/pool';
import { parseSeed, seedEnvironment } from '../apps/server/src/seed';

const root = fileURLToPath(new URL('..', import.meta.url));
const NAME = 'pgg_e2e';
const SERVER_PORT = 4010;
const AGENT_PORT = 4110;
if (!DISPOSABLE_DB_NAME.test(NAME) || !NAME.endsWith('_e2e')) throw new Error('e2e must use its own disposable database');

if (existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));
delete process.env.DATABASE_URL;
process.env.PGG_DB_NAME = NAME;
const host = process.env.PGG_DB_HOST ?? '127.0.0.1';
if (host !== '127.0.0.1' && host !== 'localhost') throw new Error('e2e only runs against a local database cluster');

const rand = (n = 24) => randomBytes(n).toString('base64url');
const secrets = {
  integrationKey: `itk_${rand(32)}`,
  agentInboundKey: rand(32),
  digestKey: rand(32),
  sessionSecret: rand(32),
  handleSecret: rand(32),
  passwords: {} as Record<string, string>,
  origin: `http://localhost:${SERVER_PORT}`,
};

const admin = new pg.Client({ connectionString: dbUrl('pgg_owner', 'postgres') });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
await admin.query(`CREATE DATABASE ${NAME} OWNER pgg_owner`);
await admin.end();

await migrateUp({
  ownerUrl: dbUrl('pgg_owner', NAME),
  migrationsDir: MIGRATIONS_DIR,
  rolePasswords: { pgg_app: process.env.PGG_APP_PASSWORD, pgg_operator: process.env.PGG_OPERATOR_DB_PASSWORD },
});
const documentText = readFileSync(path.join(root, 'config', 'governance.seed.json'), 'utf8');
for (const a of parseSeed(documentText).accounts) secrets.passwords[a.username] = `E2e!${rand(18)}`;
const operatorDb = createDb(dbUrl('pgg_operator', NAME), { max: 2 });
await seedEnvironment(operatorDb, { documentText, passwords: secrets.passwords, integrationKey: secrets.integrationKey, operatorId: 'operator-e2e' });
await operatorDb.destroy();
mkdirSync(path.join(root, '.local'), { recursive: true });
writeFileSync(path.join(root, '.local', 'e2e-env.json'), JSON.stringify(secrets), { mode: 0o600 });

execFileSync('npm', ['run', 'build', '-w', '@pgg/web'], { cwd: root, stdio: 'ignore' });

const base = {
  ...process.env,
  PGG_DB_NAME: NAME,
  INTEGRATION_KEY: secrets.integrationKey,
  AGENT_INBOUND_KEY: secrets.agentInboundKey,
  DIGEST_KEY: secrets.digestKey,
  SESSION_SECRET: secrets.sessionSecret,
  REQUESTER_HANDLE_SECRET: secrets.handleSecret,
  PUBLIC_ORIGINS: secrets.origin,
  SERVER_PORT: String(SERVER_PORT),
  AGENT_PORT: String(AGENT_PORT),
  AGENT_URL: `http://127.0.0.1:${AGENT_PORT}`,
  GATEWAY_URL: `http://127.0.0.1:${SERVER_PORT}`,
  // The browser gets the production cookie shape (__Host- prefix, Secure). Chromium accepts Secure cookies on localhost.
  PGG_SECURE_COOKIES: 'true',
  WEB_ROOT: path.join(root, 'apps', 'web', 'dist'),
  // The automated stack ALWAYS uses the deterministic default fake provider: no live endpoint or key can reach it, whatever the developer's .env holds (S4 D6, D8).
  MODEL_BASE_URL: '',
  MODEL_NAME: '',
  MODEL_API_KEY: '',
};
const children: ChildProcess[] = [
  spawn('npx', ['tsx', 'apps/agent/src/index.ts'], { cwd: root, env: base, stdio: 'ignore' }),
  spawn('npx', ['tsx', 'apps/server/src/index.ts'], { cwd: root, env: base, stdio: 'ignore' }),
];
const stop = () => {
  for (const c of children) c.kill('SIGTERM');
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const c of children) c.on('exit', (code) => code && process.exit(code));
console.log(`e2e stack starting: server http://localhost:${SERVER_PORT}, agent 127.0.0.1:${AGENT_PORT}, database ${NAME}`);
setInterval(() => {}, 1 << 30);
