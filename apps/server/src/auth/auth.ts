import { sql } from 'kysely';
import type { AuditInput } from '../audit/audit';
import type { Db } from '../db/pool';
import type { Trx } from '../db/tx';
import { hmacHex, randomToken, sha256Hex } from '../security/hash';

// ---------------------------------------------------------------------------------------------------------------------
// Supported Integration credential (agent runtime). Only the SHA-256 hash of the key is stored (R9.1).
// ---------------------------------------------------------------------------------------------------------------------
export interface IntegrationIdentity {
  id: string;
  agentId: string;
  /** SHA-256 of the presented key, kept only so the credential can be re-verified inside a governed transaction. Never logged or returned. */
  keyHash?: string;
}

export async function authenticateIntegration(db: Db, authorization: string | undefined): Promise<IntegrationIdentity | null> {
  const m = /^Bearer (\S{16,512})$/.exec(authorization ?? '');
  if (!m) return null;
  const keyHash = sha256Hex(m[1]!);
  const row = await db
    .selectFrom('integrations')
    .select(['id', 'agent_id'])
    .where('key_hash', '=', keyHash)
    .where('status', '=', 'ACTIVE')
    .executeTakeFirst();
  return row ? { id: row.id, agentId: row.agent_id, keyHash } : null;
}
/**
 * Re-verifies the presented credential against current state. The Gateway authenticates before any lock is taken, so a retirement or
 * credential revocation can commit in between. Every gateway path calls this again INSIDE its transaction (after L1 was granted, so it
 * sees every governance change committed before) or, for status reads, immediately before answering. Returns false when the
 * integration is RETIRED, its credential was revoked or replaced, or the row is gone.
 */
export async function integrationStillAuthenticates(q: Db | Trx, who: IntegrationIdentity): Promise<boolean> {
  let query = (q as Db).selectFrom('integrations').select('id').where('id', '=', who.id).where('status', '=', 'ACTIVE').where('key_hash', 'is not', null);
  if (who.keyHash) query = query.where('key_hash', '=', who.keyHash);
  return !!(await query.executeTakeFirst());
}
/**
 * The Response-Only Result for a credential that stopped authenticating between the Gateway's check and the transaction (R9.5): 401, no
 * evaluation, nothing persisted but a best-effort Audit Event. The integration ID is the audit identity. No credential value is involved.
 */
export function credentialNoLongerValid(integrationId: string, route: string) {
  return {
    kind: 'response-only' as const,
    httpStatus: 401,
    code: 'unauthorized',
    body: { error: 'unauthorized' },
    audit: {
      actorId: 'unauthenticated', actorType: 'SYSTEM' as const, action: 'GATEWAY_AUTHENTICATION_FAILED', resourceType: 'GATEWAY', resourceId: route,
      reasonCode: null, payload: { route, integration_id: integrationId, detail: 'the integration is retired or its credential was revoked' },
    } satisfies AuditInput,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Requester Session Reference: System-issued, expiring, bound to account + integration + generation (R9.11, R9.12).
// The raw reference is returned once to the server code that relays it to the agent; only its hash is stored.
// ---------------------------------------------------------------------------------------------------------------------
export const REQUESTER_REF_PREFIX = 'pgg_rsr_';
export const REQUESTER_REF_TTL_SECONDS = 15 * 60;

export type RequesterRefResult =
  | { ok: true; accountId: string; displayName: string }
  | { ok: false; reason: 'MISSING' | 'INVALID' | 'EXPIRED' | 'GENERATION_MISMATCH' | 'INTEGRATION_MISMATCH' | 'INACTIVE' };

export async function issueRequesterRef(
  db: Db,
  args: { accountId: string; integrationId: string; generation: string; ttlSeconds?: number },
): Promise<string> {
  const token = randomToken(REQUESTER_REF_PREFIX, 32);
  const ttl = args.ttlSeconds ?? REQUESTER_REF_TTL_SECONDS;
  await sql`
    insert into requester_session_refs (ref_hash, account_id, integration_id, environment_generation, expires_at)
    values (${sha256Hex(token)}, ${args.accountId}, ${args.integrationId}, ${args.generation}, now() + make_interval(secs => ${ttl}))
  `.execute(db);
  return token;
}

/** Validates issuer (this deployment's table), expiry, requester, integration binding and generation, server-side. */
export async function resolveRequesterRef(
  q: Db | Trx,
  token: string | null | undefined,
  integrationId: string,
  generation: string,
): Promise<RequesterRefResult> {
  if (!token) return { ok: false, reason: 'MISSING' };
  if (!token.startsWith(REQUESTER_REF_PREFIX) || token.length > 200) return { ok: false, reason: 'INVALID' };
  const r = await sql<{
    account_id: string;
    integration_id: string;
    environment_generation: string;
    live: boolean;
    display_name: string;
    active: boolean;
  }>`
    select r.account_id, r.integration_id, r.environment_generation, r.expires_at > now() as live, a.display_name, a.active
    from requester_session_refs r join accounts a on a.id = r.account_id
    where r.ref_hash = ${sha256Hex(token)}
  `.execute(q);
  const row = r.rows[0];
  if (!row) return { ok: false, reason: 'INVALID' };
  if (row.environment_generation !== generation) return { ok: false, reason: 'GENERATION_MISMATCH' };
  if (row.integration_id !== integrationId) return { ok: false, reason: 'INTEGRATION_MISMATCH' };
  if (!row.live) return { ok: false, reason: 'EXPIRED' };
  if (!row.active) return { ok: false, reason: 'INACTIVE' };
  return { ok: true, accountId: row.account_id, displayName: row.display_name };
}

// ---------------------------------------------------------------------------------------------------------------------
// Human sessions: server-side, random 256-bit id in an HttpOnly cookie, stored as HMAC(SESSION_SECRET, id) (R9.2).
// ---------------------------------------------------------------------------------------------------------------------
export const SESSION_IDLE_MINUTES = 30;
export const SESSION_ABSOLUTE_HOURS = 8;

export interface SessionInfo {
  idHash: string;
  csrfSecret: string;
  account: { id: string; username: string; displayName: string; roles: string[] };
}

export async function createSession(db: Db, sessionSecret: string, accountId: string): Promise<{ id: string; csrfSecret: string }> {
  const id = randomToken('', 32);
  const csrfSecret = randomToken('', 32);
  await db
    .insertInto('sessions')
    .values({ id_hash: hmacHex(sessionSecret, id), account_id: accountId, csrf_secret: csrfSecret, created_at: new Date(), last_seen_at: new Date() })
    .execute();
  return { id, csrfSecret };
}

export async function loadSession(db: Db, sessionSecret: string, cookieValue: string | undefined): Promise<SessionInfo | null> {
  if (!cookieValue || cookieValue.length > 200) return null;
  const idHash = hmacHex(sessionSecret, cookieValue);
  const r = await sql<{
    csrf_secret: string;
    last_seen_at: Date;
    id: string;
    username: string;
    display_name: string;
    roles: string[];
    stale: boolean;
  }>`
    select s.csrf_secret, s.last_seen_at, a.id, a.username, a.display_name, a.roles,
           (s.last_seen_at < now() - interval '60 seconds') as stale
    from sessions s join accounts a on a.id = s.account_id
    where s.id_hash = ${idHash} and a.active
      and s.last_seen_at > now() - make_interval(mins => ${SESSION_IDLE_MINUTES})
      and s.created_at > now() - make_interval(hours => ${SESSION_ABSOLUTE_HOURS})
  `.execute(db);
  const row = r.rows[0];
  if (!row) return null;
  if (row.stale) await sql`update sessions set last_seen_at = now() where id_hash = ${idHash}`.execute(db);
  return {
    idHash,
    csrfSecret: row.csrf_secret,
    account: { id: row.id, username: row.username, displayName: row.display_name, roles: row.roles },
  };
}

export async function deleteSession(db: Db, idHash: string): Promise<void> {
  await db.deleteFrom('sessions').where('id_hash', '=', idHash).execute();
}

export async function deleteSessionByCookie(db: Db, sessionSecret: string, cookieValue: string | undefined): Promise<void> {
  if (cookieValue) await deleteSession(db, hmacHex(sessionSecret, cookieValue));
}
