import { ActionRequestBodySchema, ExecuteBodySchema, fieldErrors } from '@pgg/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { authenticateIntegration, type IntegrationIdentity } from '../auth/auth';
import { bestEffortAudit } from '../audit/audit';
import type { AppConfig } from '../config/env';
import type { Db } from '../db/pool';
import { runExecute, type ExecuteDeps } from '../execute/execute';
import { runRelease } from '../execute/release';
import { runIntake, type IntakeDeps, type IntakeResult } from '../intake/intake';
import { lookupStatus } from '../intake/status';
import { refuseFenced } from './fenced';

declare module 'fastify' {
  interface FastifyRequest {
    integration?: IntegrationIdentity;
  }
}

const REQUESTER_HEADER = 'x-pgg-requester-session';

const header = (v: string | string[] | undefined): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

function sendResult(reply: FastifyReply, result: IntakeResult | Awaited<ReturnType<typeof runExecute>>) {
  if (result.kind === 'response-only') {
    if (result.retryAfter) reply.header('Retry-After', String(result.retryAfter));
    return reply.code(result.httpStatus).send(result.body);
  }
  return reply.code(result.httpStatus).send(result.body);
}

/**
 * Gateway routes (/gw/v1). They accept only the integration credential and a Requester Session Reference. A human session
 * cookie never authenticates here (R1.6, R8.10, R9.5). Every response is `no-store` (R32.18).
 */
export async function gatewayRoutes(app: FastifyInstance, opts: { db: Db; config: AppConfig; intake: IntakeDeps; execute: ExecuteDeps; isFenced?: () => boolean }) {
  const { db } = opts;
  const fenced = opts.isFenced ?? (() => false);

  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache');
    const integration = await authenticateIntegration(db, req.headers.authorization);
    if (!integration) {
      // R9.5: rejected without evaluation, and audited when the audit store is writable.
      await bestEffortAudit(db, {
        actorId: 'unauthenticated',
        actorType: 'SYSTEM',
        action: 'GATEWAY_AUTHENTICATION_FAILED',
        resourceType: 'GATEWAY',
        resourceId: req.routeOptions?.url ?? 'gateway',
        reasonCode: null,
        payload: { method: req.method, route: req.routeOptions?.url ?? null },
      });
      return reply.code(401).send({ error: 'unauthorized' });
    }
    req.integration = integration;
    // After authentication, so an unauthenticated caller still gets the audited 401. Only state-changing requests are refused.
    if (req.method !== 'GET' && req.method !== 'HEAD' && fenced()) return refuseFenced(reply);
  });

  app.post('/actions', async (req, reply) => {
    const integration = req.integration!;
    const parsed = ActionRequestBodySchema.safeParse(req.body);
    if (!parsed.success) {
      const details = fieldErrors(parsed.error);
      await bestEffortAudit(db, {
        actorId: integration.agentId,
        actorType: 'AGENT',
        action: 'REQUEST_REJECTED',
        resourceType: 'ACTION_REQUEST',
        resourceId: '(not created)',
        payload: { reason: 'schema validation failed', fields: details.map((d) => d.field) },
      });
      return reply.code(400).send({ error: 'validation_error', details });
    }
    const result = await runIntake(opts.intake, {
      integration,
      requesterRef: header(req.headers[REQUESTER_HEADER]),
      body: parsed.data,
    });
    if (result.kind === 'response-only' && result.audit) await bestEffortAudit(db, result.audit);
    return sendResult(reply, result);
  });

  app.post<{ Params: { id: string } }>('/actions/:id/execute', async (req, reply) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = ExecuteBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'validation_error', details: fieldErrors(parsed.error) }); // no business parameters are accepted here
    const result = await runExecute(opts.execute, {
      integration: req.integration!,
      requesterRef: header(req.headers[REQUESTER_HEADER]),
      requestId: req.params.id,
      approvalId: parsed.data.approval_id,
    });
    if (result.kind === 'response-only' && result.audit) await bestEffortAudit(db, result.audit);
    return sendResult(reply, result);
  });

  // Output Release Request (R32.11): served only from the stored result. This route has no path to the model adapter (design 3.7).
  app.post<{ Params: { id: string } }>('/actions/:id/release', async (req, reply) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return reply.code(404).send({ error: 'not_found' });
    const result = await runRelease(
      { db, config: opts.config, evaluate: opts.execute.evaluate, clock: opts.execute.clock },
      { caller: { kind: 'AGENT', integration: req.integration!, requesterRef: header(req.headers[REQUESTER_HEADER]) }, requestId: req.params.id },
    );
    if (result.kind === 'response-only') {
      if (result.audit) await bestEffortAudit(db, result.audit);
      return sendResult(reply, result);
    }
    reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache'); // every response that may carry protected output (R32.18)
    const { output } = result;
    return reply.code(200).send(output ? { ...result.body, output } : result.body);
  });
  app.get<{ Params: { id: string } }>('/actions/:id/status', async (req, reply) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return reply.code(404).send({ error: 'not_found' });
    const r = await lookupStatus(db, {
      integration: req.integration!,
      requesterRef: header(req.headers[REQUESTER_HEADER]),
      by: { kind: 'id', id: req.params.id },
      modelTimeoutMs: opts.config.modelTimeoutMs,
    });
    if (r.audit) await bestEffortAudit(db, r.audit);
    return reply.code(r.httpStatus).send(r.body);
  });

  app.get<{ Params: { key: string } }>('/actions/by-key/:key/status', async (req, reply) => {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(req.params.key)) return reply.code(404).send({ error: 'not_found' });
    const r = await lookupStatus(db, {
      integration: req.integration!,
      requesterRef: header(req.headers[REQUESTER_HEADER]),
      by: { kind: 'key', key: req.params.key },
      modelTimeoutMs: opts.config.modelTimeoutMs,
    });
    if (r.audit) await bestEffortAudit(db, r.audit);
    return reply.code(r.httpStatus).send(r.body);
  });
}
