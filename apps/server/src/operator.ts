import { readFileSync } from 'node:fs';
import { CredentialError, issueIntegrationCredential, revokeIntegrationCredential } from './integration-credentials';
import { parseSeed, passwordVarName, seedEnvironment, SeedError } from './seed';
import { dbUrl } from './config/db-urls';
import { createDb } from './db/pool';
// Operator command line. It runs with the operator database role, which the web application never holds.
//   seed                    --config <file>
//   issue-integration-key   --integration <id>        prints the new key ONCE, alone, on stdout
//   revoke-integration-key  --integration <id> --reason <text>
// A key is never accepted as an argument and is never written anywhere but stdout, once, after the credential committed.
const USAGE = 'usage: operator.ts seed --config <file> | issue-integration-key --integration <id> | revoke-integration-key --integration <id> --reason <text>';
const flag = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
function operatorDbOrExit(): { db: ReturnType<typeof createDb> } | { exit: number } {
  try {
    return { db: createDb(dbUrl('pgg_operator', process.env.PGG_DB_NAME ?? 'pgg_dev'), { max: 2 }) }; // the operator credential only, never the app or owner one
  } catch (err) {
    console.error(`refused: ${(err as Error).message}`);
    return { exit: 1 };
  }
}
async function credentialCommand(cmd: 'issue-integration-key' | 'revoke-integration-key', rest: string[]): Promise<number> {
  const operatorId = process.env.PGG_OPERATOR_ID;
  if (!operatorId) {
    console.error('PGG_OPERATOR_ID is required: every operator action is attributed to a named operator');
    return 2;
  }
  const integrationId = flag(rest, '--integration');
  if (!integrationId) {
    console.error(`${cmd} requires --integration <id>`);
    return 2;
  }
  const opened = operatorDbOrExit();
  if ('exit' in opened) return opened.exit;
  try {
    if (cmd === 'issue-integration-key') {
      const { key } = await issueIntegrationCredential(opened.db, { integrationId, operatorId });
      // The one and only place the plaintext leaves the process. Everything else goes to stderr so that `> file` captures just the key.
      console.error(`issued a credential for integration ${integrationId}. The key is on stdout below, once. It cannot be shown again; if it is lost, revoke and issue again.`);
      process.stdout.write(`${key}\n`);
    } else {
      const reason = flag(rest, '--reason');
      if (!reason) {
        console.error('revoke-integration-key requires --reason <text>');
        return 2;
      }
      await revokeIntegrationCredential(opened.db, { integrationId, operatorId, reason });
      console.error(`revoked the credential of integration ${integrationId}. It no longer authenticates.`);
    }
    return 0;
  } catch (err) {
    if (err instanceof CredentialError) {
      console.error(`${cmd} refused (${err.code}): ${err.message}`);
      return 1;
    }
    throw err;
  } finally {
    await opened.db.destroy();
  }
}
async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'issue-integration-key' || cmd === 'revoke-integration-key') return credentialCommand(cmd, rest);
  if (cmd !== 'seed') {
    console.error(USAGE);
    return 2;
  }
  const file = flag(rest, '--config');
  if (!file) {
    console.error('seed requires --config <file>');
    return 2;
  }
  const operatorId = process.env.PGG_OPERATOR_ID;
  if (!operatorId) {
    console.error('PGG_OPERATOR_ID is required: every operator action is attributed to a named operator');
    return 2;
  }
  const documentText = readFileSync(file, 'utf8');
  const cfg = parseSeed(documentText);
  const passwords: Record<string, string> = {};
  for (const a of cfg.accounts) {
    const v = process.env[passwordVarName(a.username)];
    if (v) passwords[a.username] = v;
  }
  const opened = operatorDbOrExit();
  if ('exit' in opened) return opened.exit;
  const db = opened.db;
  try {
    const { generation } = await seedEnvironment(db, {
      documentText,
      passwords,
      integrationKey: process.env.INTEGRATION_KEY ?? '',
      operatorId,
    });
    console.log(`seeded environment generation ${generation} (${cfg.accounts.length} accounts)`);
    return 0;
  } catch (err) {
    if (err instanceof SeedError) {
      console.error(`seed refused: ${err.message}`);
      return 1;
    }
    throw err;
  } finally {
    await db.destroy();
  }
}
process.exitCode = await main();
