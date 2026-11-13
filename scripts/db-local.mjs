// Manages an isolated, project-local PostgreSQL cluster under .local/pg (port PGG_DB_PORT, default 55432).
// It does not touch any other PostgreSQL server on this machine.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';

try {
  process.loadEnvFile('.env');
} catch {
  /* .env is optional for status/stop */
}
const root = path.resolve('.local/pg');
const data = path.join(root, 'data');
const log = path.join(root, 'postgres.log');
const port = process.env.PGG_DB_PORT ?? '55432';

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

const cmd = process.argv[2];
switch (cmd) {
  case 'init': {
    if (existsSync(data)) {
      console.log(`cluster already initialised at ${data}`);
      break;
    }
    const pw = process.env.PGG_OWNER_PASSWORD;
    if (!pw) {
      console.error('PGG_OWNER_PASSWORD is not set. Run `npm run gen:secrets` first.');
      process.exit(1);
    }
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const pwfile = path.join(root, '.pwfile');
    writeFileSync(pwfile, pw + '\n', { mode: 0o600 });
    try {
      run('initdb', ['-D', data, '-U', 'pgg_owner', '--pwfile', pwfile, '--auth=scram-sha-256', '-E', 'UTF8', '--locale=C']);
    } finally {
      rmSync(pwfile, { force: true });
    }
    appendFileSync(
      path.join(data, 'postgresql.conf'),
      `\n# PurposeGovGate isolated local cluster\nport = ${port}\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = ''\nmax_connections = 100\n`,
    );
    console.log(`initialised isolated cluster in ${data} (port ${port}, 127.0.0.1 only)`);
    break;
  }
  case 'start':
    run('pg_ctl', ['-D', data, '-l', log, '-w', 'start']);
    break;
  case 'stop':
    run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
    break;
  case 'status': {
    const r = spawnSync('pg_ctl', ['-D', data, 'status'], { stdio: 'inherit' });
    process.exit(r.status ?? 1);
    break;
  }
  case 'destroy':
    spawnSync('pg_ctl', ['-D', data, '-m', 'immediate', 'stop'], { stdio: 'ignore' });
    rmSync(root, { recursive: true, force: true });
    console.log('removed the isolated local cluster');
    break;
  default:
    console.error('usage: node scripts/db-local.mjs init|start|stop|status|destroy');
    process.exit(2);
}
