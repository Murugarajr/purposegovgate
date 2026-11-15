import { admittedNow } from './admission';
import { insertAudit } from './audit/audit';
import type { Db } from './db/pool';
import { withGovernanceTx } from './db/tx';
import { randomToken, sha256Hex } from './security/hash';
// Integration credentials. This module is used by the operator command line ONLY (operator role, never the web application). The application
// registers an integration's metadata; it can neither create nor read nor write a credential (the app role has no privilege on key_hash).
//
// Issuance: a 256-bit key from the CSPRNG is generated here, only its SHA-256 hash is stored, and the plaintext is handed back to the caller
// exactly once, AFTER the transaction committed. It is never written to a log, audit event, export, response or file by this code. An issuance
// that fails or whose output is lost is never repeated automatically: a second issue is refused while a credential exists. Recovery is explicit:
// revoke, then issue again (same integration identity), or retire the integration and register a new one (a new identity).
export class CredentialError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'NOT_ACTIVE' | 'ALREADY_ISSUED' | 'NOT_ISSUED' | 'OPERATOR_REQUIRED' | 'REASON_REQUIRED' | 'ENVIRONMENT_RESET_IN_PROGRESS', message: string) {
    super(message);
    this.name = 'CredentialError';
  }
}
export const INTEGRATION_KEY_PREFIX = 'pgg_int_';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A short, NON-unique label of a stored hash, for a human to tell two issuances apart. It is not an identifier and not a credential. The integration ID is the identity. */
const label = (hash: string) => hash.slice(0, 8);
function check(integrationId: string, operatorId: string) {
  if (!operatorId) throw new CredentialError('OPERATOR_REQUIRED', 'an operator identity is required (PGG_OPERATOR_ID)');
  if (!UUID.test(integrationId)) throw new CredentialError('NOT_FOUND', 'the integration id is not a valid id');
}
/** Issues the first credential of an ACTIVE integration that has none. Returns the plaintext key once. */
export async function issueIntegrationCredential(operatorDb: Db, input: { integrationId: string; operatorId: string }): Promise<{ integrationId: string; key: string }> {
  check(input.integrationId, input.operatorId);
  const key = randomToken(INTEGRATION_KEY_PREFIX, 32); // 256 bits
  const hash = sha256Hex(key);
  await withGovernanceTx(operatorDb, async (trx) => {
    // Issuing a credential is refused in MAINTENANCE (S6 amendment 6). Revoking one is protective and is not.
    if (!(await admittedNow(trx, 'OPERATOR_CREDENTIAL_CHANGE'))) throw new CredentialError('ENVIRONMENT_RESET_IN_PROGRESS', 'the environment is in maintenance mode; credential issuance is refused until it ends');
    const row = await trx.selectFrom('integrations').select(['id', 'status', 'key_hash']).where('id', '=', input.integrationId).forUpdate().executeTakeFirst();
    if (!row) throw new CredentialError('NOT_FOUND', 'no such integration');
    if (row.status !== 'ACTIVE') throw new CredentialError('NOT_ACTIVE', 'a RETIRED integration cannot receive a credential');
    if (row.key_hash !== null) {
      throw new CredentialError('ALREADY_ISSUED', 'a credential was already issued for this integration and is never re-issued automatically. If its plaintext was lost, revoke it first, then issue again');
    }
    const u = await trx.updateTable('integrations').set({ key_hash: hash }).where('id', '=', row.id).where('key_hash', 'is', null).executeTakeFirst();
    if (Number(u.numUpdatedRows) !== 1) throw new CredentialError('ALREADY_ISSUED', 'the credential state changed; nothing was issued');
    await insertAudit(trx, {
      actorId: input.operatorId, actorType: 'SYSTEM', action: 'INTEGRATION_CREDENTIAL_ISSUED', resourceType: 'INTEGRATION', resourceId: row.id,
      payload: { integration_id: row.id, operator: input.operatorId, non_unique_label: label(hash) },
    });
  });
  return { integrationId: input.integrationId, key };
}
/** Removes the credential hash, which stops authentication at once. The integration, its requests and its history are untouched. */
export async function revokeIntegrationCredential(operatorDb: Db, input: { integrationId: string; operatorId: string; reason: string }): Promise<void> {
  check(input.integrationId, input.operatorId);
  if (!input.reason.trim()) throw new CredentialError('REASON_REQUIRED', 'a reason is required');
  await withGovernanceTx(operatorDb, async (trx) => {
    const row = await trx.selectFrom('integrations').select(['id', 'key_hash']).where('id', '=', input.integrationId).forUpdate().executeTakeFirst();
    if (!row) throw new CredentialError('NOT_FOUND', 'no such integration');
    if (row.key_hash === null) throw new CredentialError('NOT_ISSUED', 'this integration has no credential');
    await trx.updateTable('integrations').set({ key_hash: null }).where('id', '=', row.id).where('key_hash', 'is not', null).execute();
    await insertAudit(trx, {
      actorId: input.operatorId, actorType: 'SYSTEM', action: 'INTEGRATION_CREDENTIAL_REVOKED', resourceType: 'INTEGRATION', resourceId: row.id,
      payload: { integration_id: row.id, operator: input.operatorId, reason: input.reason.trim().slice(0, 500), non_unique_label: label(row.key_hash) },
    });
  });
}
