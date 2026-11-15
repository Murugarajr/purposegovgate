import type { Trx } from './db/tx';
import { admittedNow } from './admission';
import { MCP_TOKEN_DEFAULT_DAYS, MCP_TOKEN_MAX_DAYS, MCP_TOKEN_PREFIX, READ_SCOPES, type ReadScope } from '@pgg/core';
import { sql } from 'kysely';
import { uuidv7 } from '@pgg/core';
import { insertAudit } from './audit/audit';
import type { Db } from './db/pool';
import { withGovernanceTx } from './db/tx';
import { randomToken, sha256Hex } from './security/hash';
import { serverNow, type Clock } from './time';
// Read-only MCP tokens (R22, design 2.6, task 23).
//
// ISSUANCE (operator command line only, operator database role): a 256-bit token from the CSPRNG is generated here, only its SHA-256 is stored, and the plaintext is
// handed back once, AFTER the transaction committed. It is never written to a log, an audit event, a response or a file by this code. A lost token is revoked and issued
// again; nothing ever re-shows it. Lifetime: default 7 days, at most 30 days (also enforced by a CHECK constraint, whatever a caller passes).
//
// AUTHENTICATION (every read call, application role): the token is looked up by its hash; it must be unexpired, unrevoked and map to an ACTIVE account, and must carry the
// scope the call needs. "Checked on every call" is ENFORCEMENT at the server. It is not physical revocation: whoever holds the string still holds it, and it simply stops working.
export class McpTokenError extends Error {
  constructor(readonly code: 'OPERATOR_REQUIRED' | 'ACCOUNT_NOT_FOUND' | 'ACCOUNT_NOT_ACTIVE' | 'BAD_SCOPES' | 'BAD_TTL' | 'NOT_FOUND' | 'ALREADY_REVOKED' | 'REASON_REQUIRED' | 'ENVIRONMENT_RESET_IN_PROGRESS', message: string) {
    super(message);
    this.name = 'McpTokenError';
  }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function parseScopes(list: string): ReadScope[] {
  const parts = list.split(',').map((s) => s.trim()).filter(Boolean);
  const bad = parts.filter((s) => !(READ_SCOPES as readonly string[]).includes(s));
  if (parts.length === 0 || bad.length > 0) {
    throw new McpTokenError('BAD_SCOPES', `scopes must be a comma-separated list of: ${READ_SCOPES.join(', ')}${bad.length ? ` (not recognised: ${bad.join(', ')})` : ''}`);
  }
  return [...new Set(parts)] as ReadScope[];
}
export interface IssuedToken {
  id: string;
  /** The plaintext token. Shown to the operator once. */
  token: string;
  displayPrefix: string;
  expiresAt: Date;
  scopes: ReadScope[];
}
/** The operator's credential commands are refused in MAINTENANCE (S6 amendment 6), checked after the governance lock like every other admission decision. */
async function refuseInMaintenance(trx: Trx): Promise<void> {
  if (!(await admittedNow(trx, 'OPERATOR_CREDENTIAL_CHANGE'))) throw new McpTokenError('ENVIRONMENT_RESET_IN_PROGRESS', 'the environment is in maintenance mode; token changes are refused until it ends');
}
export async function issueMcpToken(operatorDb: Db, input: { accountId: string; scopes: ReadScope[]; ttlDays?: number; operatorId: string }): Promise<IssuedToken> {
  if (!input.operatorId) throw new McpTokenError('OPERATOR_REQUIRED', 'an operator identity is required (PGG_OPERATOR_ID)');
  if (!UUID.test(input.accountId)) throw new McpTokenError('ACCOUNT_NOT_FOUND', 'the account id is not a valid id');
  const ttl = input.ttlDays ?? MCP_TOKEN_DEFAULT_DAYS;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > MCP_TOKEN_MAX_DAYS) throw new McpTokenError('BAD_TTL', `the lifetime must be a whole number of days from 1 to ${MCP_TOKEN_MAX_DAYS}`);
  const scopes = parseScopes(input.scopes.join(','));
  const token = randomToken(MCP_TOKEN_PREFIX, 32); // 256 bits
  const id = uuidv7();
  const displayPrefix = token.slice(0, 8);
  const expiresAt = await withGovernanceTx(operatorDb, async (trx) => {
    await refuseInMaintenance(trx);
    const acct = await trx.selectFrom('accounts').select(['id', 'active']).where('id', '=', input.accountId).executeTakeFirst();
    if (!acct) throw new McpTokenError('ACCOUNT_NOT_FOUND', 'no such account');
    if (!acct.active) throw new McpTokenError('ACCOUNT_NOT_ACTIVE', 'the account is not active');
    const row = (
      await sql<{ expires_at: Date }>`
        insert into mcp_tokens (id, account_id, token_hash, display_prefix, scopes, created_by_operator, created_at, expires_at)
        values (${id}, ${input.accountId}, ${sha256Hex(token)}, ${displayPrefix}, ${scopes}::text[], ${input.operatorId}, now(), now() + (${ttl}::int * interval '1 day'))
        returning expires_at`.execute(trx)
    ).rows[0]!;
    await insertAudit(trx, {
      actorId: input.operatorId, actorType: 'SYSTEM', action: 'MCP_TOKEN_ISSUED', resourceType: 'MCP_TOKEN', resourceId: id,
      payload: { record_id: id, account_id: input.accountId, scopes, expires_at: row.expires_at.toISOString(), display_prefix: displayPrefix, operator: input.operatorId },
    });
    return row.expires_at;
  });
  return { id, token, displayPrefix, expiresAt, scopes };
}
export async function revokeMcpToken(operatorDb: Db, input: { tokenId: string; operatorId: string; reason: string }): Promise<void> {
  if (!input.operatorId) throw new McpTokenError('OPERATOR_REQUIRED', 'an operator identity is required (PGG_OPERATOR_ID)');
  if (!input.reason.trim()) throw new McpTokenError('REASON_REQUIRED', 'a reason is required');
  if (!UUID.test(input.tokenId)) throw new McpTokenError('NOT_FOUND', 'the token id is not a valid id');
  await withGovernanceTx(operatorDb, async (trx) => {
    await refuseInMaintenance(trx);
    const row = await trx.selectFrom('mcp_tokens').select(['id', 'revoked_at']).where('id', '=', input.tokenId).forUpdate().executeTakeFirst();
    if (!row) throw new McpTokenError('NOT_FOUND', 'no such token');
    if (row.revoked_at) throw new McpTokenError('ALREADY_REVOKED', 'the token is already revoked');
    await trx.updateTable('mcp_tokens').set({ revoked_at: sql`now()`, revoked_by_operator: input.operatorId, revoke_reason: input.reason.trim().slice(0, 500) }).where('id', '=', row.id).execute();
    await insertAudit(trx, {
      actorId: input.operatorId, actorType: 'SYSTEM', action: 'MCP_TOKEN_REVOKED', resourceType: 'MCP_TOKEN', resourceId: row.id,
      payload: { record_id: row.id, operator: input.operatorId, reason: input.reason.trim().slice(0, 500) },
    });
  });
}
export interface ListedToken {
  id: string;
  displayPrefix: string;
  accountId: string;
  scopes: string[];
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
}
/** Lists tokens by ID, display prefix, account, scopes and expiry. Never the raw token and never the hash. */
export async function listMcpTokens(operatorDb: Db): Promise<ListedToken[]> {
  const rows = await operatorDb
    .selectFrom('mcp_tokens')
    .select(['id', 'display_prefix', 'account_id', 'scopes', 'created_at', 'expires_at', 'revoked_at', 'last_used_at'])
    .orderBy('created_at', 'desc')
    .orderBy('id')
    .execute();
  return rows.map((r) => ({ id: r.id, displayPrefix: r.display_prefix, accountId: r.account_id, scopes: r.scopes, createdAt: new Date(r.created_at), expiresAt: new Date(r.expires_at), revokedAt: r.revoked_at ? new Date(r.revoked_at) : null, lastUsedAt: r.last_used_at ? new Date(r.last_used_at) : null }));
}
export type TokenAuth =
  | { ok: true; tokenId: string; displayPrefix: string; viewer: { id: string; roles: string[] }; scopes: string[] }
  | { ok: false; status: 401 | 403; code: 'unauthorized' | 'scope_not_granted'; detail: 'MALFORMED' | 'UNKNOWN' | 'REVOKED' | 'EXPIRED' | 'ACCOUNT_INACTIVE' | 'SCOPE' | 'NOT_BEARER' };
const BEARER = /^Bearer (pggr_[A-Za-z0-9_-]{43})$/;
/** True when the header carries something that is not an MCP token (a session, an integration key, anything else): the wrong credential type for this route group. */
export const isOtherCredentialType = (authorization: string | undefined, hasCookie: boolean): boolean => hasCookie || (!!authorization && !BEARER.test(authorization));
/**
 * Authenticates one read call. Every failure is the same 401 to the caller (no hint which condition failed); the specific condition is only in `detail` for the audit record.
 * The token must be unexpired and unrevoked, its account ACTIVE, and the call's scope granted. Expiry uses server time.
 */
export async function authenticateMcpToken(db: Db, authorization: string | undefined, scope: ReadScope, clock?: Clock): Promise<TokenAuth> {
  const m = BEARER.exec(authorization ?? '');
  if (!m) return { ok: false, status: 401, code: 'unauthorized', detail: authorization ? 'MALFORMED' : 'NOT_BEARER' };
  const row = await db.selectFrom('mcp_tokens').select(['id', 'account_id', 'scopes', 'expires_at', 'revoked_at', 'display_prefix']).where('token_hash', '=', sha256Hex(m[1]!)).executeTakeFirst();
  if (!row) return { ok: false, status: 401, code: 'unauthorized', detail: 'UNKNOWN' };
  const now = await serverNow(db, clock);
  if (row.revoked_at) return { ok: false, status: 401, code: 'unauthorized', detail: 'REVOKED' };
  if (new Date(row.expires_at).getTime() <= now.getTime()) return { ok: false, status: 401, code: 'unauthorized', detail: 'EXPIRED' };
  const acct = await db.selectFrom('accounts').select(['id', 'roles', 'active']).where('id', '=', row.account_id).executeTakeFirst();
  if (!acct || !acct.active) return { ok: false, status: 401, code: 'unauthorized', detail: 'ACCOUNT_INACTIVE' };
  if (!row.scopes.includes(scope)) return { ok: false, status: 403, code: 'scope_not_granted', detail: 'SCOPE' };
  // Last use, at most once a minute: bookkeeping about the token, never a governance write.
  await sql`update mcp_tokens set last_used_at = ${now} where id = ${row.id} and (last_used_at is null or last_used_at < ${new Date(now.getTime() - 60_000)})`.execute(db).catch(() => undefined);
  return { ok: true, tokenId: row.id, displayPrefix: row.display_prefix, viewer: { id: acct.id, roles: acct.roles }, scopes: row.scopes };
}
