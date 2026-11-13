import { createHmac } from 'node:crypto';

export const REQUESTER_HANDLE_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Requester handle for the internal server-to-agent hop (S2, task 12.1).
 *
 * It lets the agent correlate its own pending operations across chat turns, because the Requester Session Reference changes on
 * every turn. It is scoped to the environment generation, the integration and the requester account, and is keyed by a secret
 * only the server holds (never an integration credential). It is NOT an authorization token: every poll, execution and receipt
 * retry still needs a fresh Requester Session Reference. It is not part of the Material Parameters digest (D1), and it never
 * goes to the browser.
 */
export function requesterHandle(secret: string, scope: { generation: string; integrationId: string; accountId: string }): string {
  return createHmac('sha256', secret)
    .update(`pgg-requester-handle:v1|${scope.generation}|${scope.integrationId}|${scope.accountId}`, 'utf8')
    .digest('hex');
}
