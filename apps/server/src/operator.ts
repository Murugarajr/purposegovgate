import { readFileSync } from 'node:fs';
import { CredentialError, issueIntegrationCredential, revokeIntegrationCredential } from './integration-credentials';
import { McpTokenError, issueMcpToken, listMcpTokens, parseScopes, revokeMcpToken } from './mcp-tokens';
import { parseSeed, passwordVarName, seedEnvironment, SeedError } from './seed';
import { dbUrl } from './config/db-urls';
import { runResetCommand } from './reset/cli';
import { createDb } from './db/pool';
// Operator command line. It runs with the operator database role, which the web application never holds.
//   seed                    --config <file>
//   issue-integration-key   --integration <id>        prints the new key ONCE, alone, on stdout
//   revoke-integration-key  --integration <id> --reason <text>
//   mcp-token issue         --account <id> --scopes <list> [--ttl <days>]   prints the new read-only MCP token ONCE, alone, on stdout
//   mcp-token revoke        <token-id> --reason <text>
//   mcp-token list                                                           ID, display prefix, account, scopes, expiry. Never the token or its hash.
//   reset start|status|drain|export|skip-export|teardown|abort   and   maintenance inspect|exit      (task 27.2; see docs/RESET.md and `operator reset`)
// A key is never accepted as an argument and is never written anywhere but stdout, once, after the credential committed.
const USAGE =
  'usage: operator.ts seed --config <file> | issue-integration-key --integration <id> | revoke-integration-key --integration <id> --reason <text> | mcp-token issue --account <id> --scopes <list> [--ttl <days>] | mcp-token revoke <token-id> --reason <text> | mcp-token list | reset ... | maintenance ... (run `operator reset` for the list)';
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
/**
 * `mcp-token issue|revoke|list` (task 23). The plaintext token is written to stdout once, alone, after the database committed, and nowhere else: a lost token is revoked and
 * issued again. Everything else goes to stderr, so `> file` captures only the token. Write it to an owner-only file (see the README), never paste it into a shared place.
 */
async function mcpTokenCommand(rest: string[]): Promise<number> {
  const [sub, ...args] = rest;
  const operatorId = process.env.PGG_OPERATOR_ID;
  if (!operatorId) {
    console.error('PGG_OPERATOR_ID is required: every operator action is attributed to a named operator');
    return 2;
  }
  const opened = operatorDbOrExit();
  if ('exit' in opened) return opened.exit;
  try {
    if (sub === 'issue') {
      const account = flag(args, '--account');
      const scopesText = flag(args, '--scopes');
      if (!account || !scopesText) {
        console.error('mcp-token issue requires --account <id> and --scopes <comma-separated list>');
        return 2;
      }
      const ttlText = flag(args, '--ttl');
      const ttl = ttlText === undefined ? undefined : Number(ttlText);
      const issued = await issueMcpToken(opened.db, { accountId: account, scopes: parseScopes(scopesText), ttlDays: ttl, operatorId });
      console.error(`issued MCP token ${issued.id} (prefix ${issued.displayPrefix}) for account ${account}, scopes ${issued.scopes.join(',')}, expires ${issued.expiresAt.toISOString()}.`);
      console.error('The token is on stdout below, once. It cannot be shown again; if it is lost, revoke it and issue another. Keep it in an owner-only file.');
      process.stdout.write(`${issued.token}\n`);
      return 0;
    }
    if (sub === 'revoke') {
      const id = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--reason');
      const reason = flag(args, '--reason');
      if (!id || !reason) {
        console.error('mcp-token revoke requires <token-id> and --reason <text>');
        return 2;
      }
      await revokeMcpToken(opened.db, { tokenId: id, operatorId, reason });
      console.error(`revoked MCP token ${id}. It no longer authenticates.`);
      return 0;
    }
    if (sub === 'list') {
      const rows = await listMcpTokens(opened.db);
      for (const t of rows) {
        const state = t.revokedAt ? 'REVOKED' : t.expiresAt.getTime() <= Date.now() ? 'EXPIRED' : 'ACTIVE';
        console.log([t.id, t.displayPrefix, t.accountId, t.scopes.join(','), `expires ${t.expiresAt.toISOString()}`, state].join('  '));
      }
      if (rows.length === 0) console.log('no MCP tokens');
      return 0;
    }
    console.error(USAGE);
    return 2;
  } catch (err) {
    if (err instanceof McpTokenError) {
      console.error(`mcp-token ${sub} refused (${err.code}): ${err.message}`);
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
  if (cmd === 'mcp-token') return mcpTokenCommand(rest);
  if (cmd === 'reset' || cmd === 'maintenance') return runResetCommand(cmd, rest);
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
