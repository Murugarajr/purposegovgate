import { ReadAlertsQuerySchema, ReadListQuerySchema, ReadTimelineQuerySchema, RISK_TIER_LABEL, fieldErrors, type ReadScope } from '@pgg/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { listApprovalTasks } from '../approvals/approvals';
import { bestEffortAudit } from '../audit/audit';
import type { AppConfig } from '../config/env';
import type { Db } from '../db/pool';
import { authenticateMcpToken, isOtherCredentialType } from '../mcp-tokens';
import type { Clock } from '../time';
import { readAgentScope, listAgents } from '../views/agents';
import { listAlerts } from '../views/alerts';
import { explainDecision, listDenials, readTimeline } from '../views/audit';
import { withViewRead } from '../views/tx';
import { loadVisibility, type Viewer } from '../views/visibility';
// The read API (`/api/v1/read/*`, design 2.6, task 23). GET ONLY: any other method is refused before anything else happens. A scoped, expiring, revocable token mapped to ONE human account
// authenticates every call (never a session cookie, an integration key or anything else), and every call is authorized against the token's scopes, the account's CURRENT roles and
// the object-level visibility, read fresh from the database on that call. The MCP process is only an HTTP client of this API: it holds no database access, so it cannot do anything
// a direct call with the same token could not.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface ReadRouteDeps {
  db: Db;
  config: AppConfig;
  clock?: Clock;
}
export async function readRoutes(app: FastifyInstance, deps: ReadRouteDeps): Promise<void> {
  const { db, config } = deps;
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache');
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply.code(405).header('Allow', 'GET').send({ error: 'method_not_allowed' });
  });
  async function authorize(req: FastifyRequest, reply: FastifyReply, scope: ReadScope): Promise<Viewer | null> {
    const route = req.routeOptions?.url ?? req.url.split('?')[0]!;
    const refuse = async (status: 401 | 403, code: string, detail: string) => {
      // Recorded without the credential or any part of it. The caller gets the same answer whatever the cause (except a missing scope, which is not a secret once authenticated).
      await bestEffortAudit(db, { actorId: 'unauthenticated', actorType: 'SYSTEM', action: 'READ_API_AUTHENTICATION_FAILED', resourceType: 'READ_API', resourceId: route, payload: { route, detail } });
      if (status === 401) reply.header('WWW-Authenticate', 'Bearer');
      void reply.code(status).send({ error: code });
      return null;
    };
    if (isOtherCredentialType(req.headers.authorization, !!req.cookies?.[config.cookieName])) return refuse(401, 'unauthorized', 'WRONG_CREDENTIAL_TYPE');
    const a = await authenticateMcpToken(db, req.headers.authorization, scope, deps.clock);
    if (!a.ok) return refuse(a.status, a.code, a.detail);
    return a.viewer;
  }
  /** Authenticates, then runs the read in one snapshot as the view role with the viewer's fresh visibility. A null result is the same 404 whether the object is missing or not visible. */
  async function guarded<T>(req: FastifyRequest, reply: FastifyReply, scope: ReadScope, fn: (q: Parameters<Parameters<typeof withViewRead>[1]>[0], vis: Awaited<ReturnType<typeof loadVisibility>>) => Promise<T | null>) {
    const viewer = await authorize(req, reply, scope);
    if (!viewer) return;
    const out = await withViewRead(db, async (q) => fn(q, await loadVisibility(q, viewer)));
    if (out === null) return reply.code(404).send({ error: 'not_found' });
    return reply.code(200).send(out);
  }
  const bad = (reply: FastifyReply, err: Parameters<typeof fieldErrors>[0]) => reply.code(400).send({ error: 'validation_error', details: fieldErrors(err) });
  // list_agents
  app.get('/agents', async (req, reply) => {
    const p = ReadListQuerySchema.safeParse(req.query);
    if (!p.success) return bad(reply, p.error);
    return guarded(req, reply, 'read:agents', async (q, vis) => ({ ...(await listAgents(q, vis, p.data.limit ?? 50)), riskTierNote: RISK_TIER_LABEL }));
  });
  // get_agent_scope
  app.get<{ Params: { id: string } }>('/agents/:id/scope', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not_found' });
    return guarded(req, reply, 'read:scope', (q, vis) => readAgentScope(q, vis, req.params.id));
  });
  // get_pending_approvals: the tasks the account could see in the approval queue, WITHOUT the digest or the parameters. A read tool can never be used to approve.
  app.get('/approvals/pending', async (req, reply) => {
    const p = ReadListQuerySchema.safeParse(req.query);
    if (!p.success) return bad(reply, p.error);
    const viewer = await authorize(req, reply, 'read:approvals');
    if (!viewer) return;
    const acct = await db.selectFrom('accounts').select(['id', 'username', 'display_name', 'roles']).where('id', '=', viewer.id).executeTakeFirst();
    if (!acct) return reply.code(401).send({ error: 'unauthorized' });
    const tasks = await listApprovalTasks(db, { id: acct.id, username: acct.username, displayName: acct.display_name, roles: acct.roles }, deps.clock);
    const items = tasks.slice(0, p.data.limit ?? 50).map((t) => ({
      taskId: t.taskId, requestId: t.requestId, agent: t.agent, action: t.action, resource: t.resource, riskTier: t.riskTier, riskTierLabel: RISK_TIER_LABEL, requester: t.requester,
      requestedAt: t.requestedAt, expiresAt: t.expiresAt, requiredRole: t.requiredRole, policyVersion: t.policyVersion, canDecide: t.canDecide, reason: t.reason,
    }));
    return reply.code(200).send({ total: tasks.length, tasks: items });
  });
  // get_request_audit_timeline
  app.get<{ Params: { id: string } }>('/requests/:id/audit', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not_found' });
    const p = ReadTimelineQuerySchema.safeParse(req.query);
    if (!p.success) return bad(reply, p.error);
    return guarded(req, reply, 'read:audit', (q, vis) => readTimeline(q, vis, req.params.id, p.data.limit ?? 100));
  });
  // list_alerts_and_violations: Alerts and recorded policy denials, as two separate sections (D2).
  app.get('/alerts', async (req, reply) => {
    const p = ReadAlertsQuerySchema.safeParse(req.query);
    if (!p.success) return bad(reply, p.error);
    const kind = p.data.kind ?? 'both';
    return guarded(req, reply, 'read:alerts', async (q, vis) => ({
      ...(kind !== 'denials' ? { alerts: await listAlerts(q, vis, { activeOnly: true, limit: p.data.limit ?? 50 }) } : {}),
      ...(kind !== 'alerts' ? { recordedPolicyDenials: await listDenials(q, vis, { limit: p.data.limit ?? 20 }) } : {}),
    }));
  });
  // explain_decision
  app.get<{ Params: { id: string } }>('/decisions/:id/explanation', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not_found' });
    return guarded(req, reply, 'read:explain', (q, vis) => explainDecision(q, vis, req.params.id));
  });
}
