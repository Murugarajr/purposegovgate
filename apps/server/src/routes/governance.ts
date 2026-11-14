import {
  OwnersBodySchema,
  ResumeBodySchema,
  SuspensionRequestDecisionSchema,
  SuspensionTargetSchema,
  fieldErrors,
} from '@pgg/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Actor } from '../approvals/approvals';
import { bestEffortAudit } from '../audit/audit';
import type { SessionInfo } from '../auth/auth';
import type { AppConfig } from '../config/env';
import type { Db } from '../db/pool';
import type { Clock } from '../time';
import type { GovDeps, GovResult } from '../governance/common';
import { reassignOwners } from '../governance/owners';
import { decideSuspensionRequest, resume, submitSuspensionRequest, suspend, withdrawSuspensionRequest } from '../governance/suspensions';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface GovernanceRouteDeps {
  db: Db;
  config: AppConfig;
  clock?: Clock;
  requireSession: (req: FastifyRequest, reply: FastifyReply, opts: { csrf: boolean }) => Promise<SessionInfo | null>;
}

/** Sends a GovResult. Every governance response is uncached and carries only stable codes and plain explanations. */
export function send(reply: FastifyReply, r: GovResult) {
  if (r.retryAfter) reply.header('Retry-After', String(r.retryAfter));
  return reply.code(r.status).send(r.body);
}

/**
 * Cheap pre-check before any lock is taken, so an unauthorized caller never waits for L1. It is NOT the authorization: every path
 * re-reads the account and the owner assignment after L1 and decides again. A rejection is recorded (R27.10).
 */
export async function precheckRoles(deps: GovernanceRouteDeps, reply: FastifyReply, who: Actor, anyOf: string[], target: { resourceType: string; resourceId: string; action: string }): Promise<boolean> {
  if (who.roles.some((r) => anyOf.includes(r))) return true;
  await bestEffortAudit(deps.db, {
    actorId: who.id, actorType: 'USER', action: target.action, resourceType: target.resourceType, resourceId: target.resourceId,
    reasonCode: 'GOVERNANCE_NOT_AUTHORIZED', payload: { required_any_of: anyOf },
  });
  void reply.code(403).send({ error: 'GOVERNANCE_NOT_AUTHORIZED', explanation: 'Your role does not allow this governance action.' });
  return false;
}

export function registerGovernanceRoutes(app: FastifyInstance, deps: GovernanceRouteDeps): void {
  const gov: GovDeps = { db: deps.db, config: deps.config, clock: deps.clock };
  const P = '/governance';

  /** Session (fresh, from the cookie), CSRF for state changes, and body validation. Returns null after replying. */
  async function begin(
    req: FastifyRequest,
    reply: FastifyReply,
    schema: { safeParse: (v: unknown) => any } | null,
  ): Promise<{ who: Actor; body: any } | null> {
    const s = await deps.requireSession(req, reply, { csrf: true });
    if (!s) return null;
    let body: unknown = undefined;
    if (schema) {
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        void reply.code(400).send({ error: 'validation_error', details: fieldErrors(parsed.error) });
        return null;
      }
      body = parsed.data;
    }
    return { who: s.account, body };
  }
  const idParam = (req: FastifyRequest, reply: FastifyReply): string | null => {
    const id = (req.params as { id?: string }).id ?? '';
    if (!UUID.test(id)) {
      void reply.code(404).send({ error: 'not_found' });
      return null;
    }
    return id;
  };

  // --- 14.1 suspension, resumption, Suspension Requests ------------------------------------------------------------------------------
  app.post(`${P}/suspensions`, async (req, reply) => {
    const c = await begin(req, reply, SuspensionTargetSchema);
    if (!c) return;
    const t = c.body as ReturnType<typeof SuspensionTargetSchema.parse>;
    const rid = t.target_type === 'AGENT' ? t.agent_id : t.use_case_id;
    if (!(await precheckRoles(deps, reply, c.who, ['Administrator', 'Security Owner'], { action: 'SUSPENSION_REJECTED', resourceType: t.target_type === 'AGENT' ? 'AGENT' : 'USE_CASE', resourceId: rid }))) return;
    return send(reply, await suspend(gov, c.who, t));
  });
  app.post<{ Params: { id: string } }>(`${P}/suspensions/:id/resume`, async (req, reply) => {
    const c = await begin(req, reply, ResumeBodySchema);
    if (!c) return;
    const id = idParam(req, reply);
    if (!id) return;
    if (!(await precheckRoles(deps, reply, c.who, ['Administrator', 'Security Owner'], { action: 'RESUME_REJECTED', resourceType: 'SUSPENSION', resourceId: id }))) return;
    return send(reply, await resume(gov, c.who, id, c.body.reason));
  });
  app.post(`${P}/suspension-requests`, async (req, reply) => {
    const c = await begin(req, reply, SuspensionTargetSchema);
    if (!c) return;
    const t = c.body as ReturnType<typeof SuspensionTargetSchema.parse>;
    const rid = t.target_type === 'AGENT' ? t.agent_id : t.use_case_id;
    if (!(await precheckRoles(deps, reply, c.who, ['Business Owner', 'Data Owner', 'Legal Owner'], { action: 'SUSPENSION_REQUEST_REJECTED', resourceType: t.target_type === 'AGENT' ? 'AGENT' : 'USE_CASE', resourceId: rid }))) return;
    return send(reply, await submitSuspensionRequest(gov, c.who, t));
  });
  app.post<{ Params: { id: string } }>(`${P}/suspension-requests/:id/withdraw`, async (req, reply) => {
    const c = await begin(req, reply, null);
    if (!c) return;
    const id = idParam(req, reply);
    if (!id) return;
    return send(reply, await withdrawSuspensionRequest(gov, c.who, id));
  });
  app.post<{ Params: { id: string } }>(`${P}/suspension-requests/:id/decision`, async (req, reply) => {
    const c = await begin(req, reply, SuspensionRequestDecisionSchema);
    if (!c) return;
    const id = idParam(req, reply);
    if (!id) return;
    if (!(await precheckRoles(deps, reply, c.who, ['Administrator', 'Security Owner'], { action: 'SUSPENSION_REQUEST_REJECTED', resourceType: 'SUSPENSION_REQUEST', resourceId: id }))) return;
    return send(reply, await decideSuspensionRequest(gov, c.who, id, c.body.decision, c.body.reason));
  });

  // --- 14.2 owner reassignment (Administrator, R6.1) ---------------------------------------------------------------------------------
  app.post(`${P}/owners`, async (req, reply) => {
    const c = await begin(req, reply, OwnersBodySchema);
    if (!c) return;
    if (!(await precheckRoles(deps, reply, c.who, ['Administrator'], { action: 'OWNER_CHANGE_REJECTED', resourceType: 'USE_CASE', resourceId: c.body.use_case_id }))) return;
    return send(reply, await reassignOwners(gov, c.who, c.body));
  });
}
