// Writes .env from .env.example with random values. Never prints secret values. Refuses to overwrite .env.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';

const force = process.argv.includes('--force');
if (existsSync('.env') && !force) {
  console.error('.env already exists; refusing to overwrite (use --force to replace it).');
  process.exit(1);
}
const b64 = (n) => randomBytes(n).toString('base64url');
const generators = {
  PGG_OWNER_PASSWORD: () => b64(24),
  PGG_APP_PASSWORD: () => b64(24),
  PGG_OPERATOR_DB_PASSWORD: () => b64(24),
  INTEGRATION_KEY: () => `pgg_int_${b64(32)}`,
  AGENT_INBOUND_KEY: () => `pgg_inb_${b64(32)}`,
  DIGEST_KEY: () => randomBytes(32).toString('hex'),
  SESSION_SECRET: () => randomBytes(32).toString('hex'),
  REQUESTER_HANDLE_SECRET: () => randomBytes(32).toString('hex'),
};
const out = readFileSync('.env.example', 'utf8')
  .split('\n')
  .map((line) => {
    const m = /^([A-Z0-9_]+)=$/.exec(line);
    if (!m) return line;
    const key = m[1];
    if (generators[key]) return `${key}=${generators[key]()}`;
    if (key.startsWith('SEED_PASSWORD_')) return `${key}=${b64(18)}`;
    return line;
  })
  .join('\n');
writeFileSync('.env', out, { mode: 0o600 });
chmodSync('.env', 0o600);
console.log('.env written with random local secrets (git-ignored, mode 600). Values are not printed.');
