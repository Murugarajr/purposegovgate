import { createHash, timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AgentRuntime } from './runtime';

const sha = (s: string) => createHash('sha256').update(s).digest();
const safeEqual = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));
const HANDLE = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AgentServerOptions {
  runtime: AgentRuntime;
  inboundKey: string;
  logStream?: NodeJS.WritableStream;
}

/**
 * The agent's one inbound route. Only the governance server calls it, authenticated by AGENT_INBOUND_KEY. The browser
 * never talks to the agent, and the Requester Session Reference exists only on this internal hop.
 */
export async function buildAgent(opts: AgentServerOptions): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: 8 * 1024,
    logger: {
      level: 'info',
      ...(opts.logStream ? { stream: opts.logStream } : {}),
      redact: { paths: ['req.headers.authorization', 'headers.authorization', 'authorization', '*.requester_session_reference', 'requester_session_reference', '*.requester_handle', 'requester_handle'], censor: '[redacted]' },
      serializers: { req: (r: { method?: string; url?: string; id?: string }) => ({ method: r.method, url: (r.url ?? '').split('?')[0], id: r.id }) },
    },
  } as never) as unknown as FastifyInstance;

  app.addHook('onRequest', async (req, reply) => {
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    if (!m || !safeEqual(m[1]!, opts.inboundKey)) return reply.code(401).send({ error: 'unauthorized' });
  });

  app.post('/agent/v1/turns', async (req, reply) => {
    const b = req.body as Record<string, unknown> | null;
    const allowed = new Set(['message', 'requester_session_reference', 'environment_generation', 'requester_handle']);
    const valid =
      b !== null &&
      typeof b === 'object' &&
      Object.keys(b).every((k) => allowed.has(k)) &&
      typeof b.message === 'string' && b.message.trim().length > 0 && b.message.length <= 500 &&
      typeof b.requester_session_reference === 'string' && b.requester_session_reference.length > 0 && b.requester_session_reference.length <= 200 &&
      typeof b.environment_generation === 'string' && UUID.test(b.environment_generation) &&
      typeof b.requester_handle === 'string' && HANDLE.test(b.requester_handle);
    if (!valid) return reply.code(400).send({ error: 'validation_error' });
    const turn = await opts.runtime.handleTurn({
      message: b.message as string,
      requesterRef: b.requester_session_reference as string,
      generation: b.environment_generation as string,
      handle: b.requester_handle as string,
    });
    return reply.code(200).header('Cache-Control', 'no-store').send(turn);
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status >= 500) req.log.error({ err: { message: err.message } }, 'agent error');
    return reply.code(status).send({ error: status >= 500 ? 'internal_error' : 'bad_request' });
  });
  return app;
}
