import { fileURLToPath } from 'node:url';
import { dbUrl } from '../config/db-urls';
import { migrateDown, migrateUp, migrationStatus, type MigrateOptions } from './migrate';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../../../db/migrations', import.meta.url));

export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env): MigrateOptions {
  const name = env.PGG_DB_NAME ?? 'pgg_dev';
  return {
    ownerUrl: dbUrl('pgg_owner', name, env),
    migrationsDir: MIGRATIONS_DIR,
    rolePasswords: { pgg_app: env.PGG_APP_PASSWORD, pgg_operator: env.PGG_OPERATOR_DB_PASSWORD },
  };
}

const [cmd, ...flags] = process.argv.slice(2);
if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = optionsFromEnv();
  const name = process.env.PGG_DB_NAME ?? 'pgg_dev';
  if (cmd === 'up') {
    const ran = await migrateUp(opts);
    console.log(ran.length ? `applied to ${name}: ${ran.join(', ')}` : `${name} is up to date`);
  } else if (cmd === 'down') {
    const reverted = await migrateDown(opts, { all: flags.includes('--all') });
    console.log(`reverted on ${name}: ${reverted.join(', ') || '(nothing)'}`);
  } else if (cmd === 'status') {
    console.log(JSON.stringify(await migrationStatus(opts), null, 2));
  } else {
    console.error('usage: migrate-cli up | down [--all] | status');
    process.exit(2);
  }
}
