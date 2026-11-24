import type { FastifyReply } from 'fastify';

/**
 * The response to a state-changing request while the server's heartbeat is fenced (it has not renewed its single-server slot
 * for too long, so it may no longer be the only live server). Reads and `/healthz` are not refused. The body names no
 * internal state beyond this code.
 */
export const FENCED_RETRY_AFTER_SECONDS = 5;
export function refuseFenced(reply: FastifyReply) {
  return reply.code(503).header('Retry-After', String(FENCED_RETRY_AFTER_SECONDS)).send({ error: 'server_fenced' });
}
