import { AlertStatusBodySchema, AuditQuerySchema, DenialsQuerySchema, fieldErrors, type AuditQuery } from '@pgg/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { SessionInfo } from '../auth/auth';
import type { AppConfig } from '../config/env';
import type { Db } from '../db/pool';
import { editMonitoringConfig } from '../monitor/config-edit';
import { changeAlertStatus, ALERT_STATUS_ROLES } from '../monitor/alert-status';
import type { Clock } from '../time';
import { bestEffortAudit } from '../audit/audit';
import { readAgentDetail, readAgentScope, readAssetDetail, type AssetKind } from '../views/agents';
import { listAlerts } from '../views/alerts';
import { auditFilterOf, listDenials, searchAudit } from '../views/audit';
import { readDashboard, readLimitations } from '../views/dashboard';
import { canViewMonitoring, readMonitoring } from '../views/monitoring';
import { withViewRead } from '../views/tx';
import { loadVisibility } from '../views/visibility';
// The human views of S5 (R20, R18, R25, D6). Session cookie for every route, CSRF and Origin for the two writes. Every read runs in one snapshot as the narrower view role and takes
// its visibility from the one shared definition, fresh from the database on each call.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface ViewRouteDeps {
  db: Db;
  config: AppConfig;
  clock?: Clock;
  requireSession: (req: FastifyRequest, reply: FastifyReply, opts: { csrf: boolean }) => Promise<SessionInfo | null>;
}
export function registerViewRoutes(app: FastifyInstance, deps: ViewRouteDeps): void {
  const { db } = deps;
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: 'not_found' });
  async function read<T>(req: FastifyRequest, reply: FastifyReply, fn: (q: Parameters<Parameters<typeof withViewRead>[1]>[0], vis: Awaited<ReturnType<typeof loadVisibility>>, s: SessionInfo) => Promise<T | null>): Promise<void> {
    const s = await deps.requireSession(req, reply, { csrf: false });
    if (!s) return;
    const out = await withViewRead(db, async (q) => fn(q, await loadVisibility(q, s.account), s));
    if (out === null) {
      notFound(reply);
      return;
    }
    reply.code(200).send(out);
  }
  app.get('/dashboard', async (req, reply) => read(req, reply, (q, vis) => readDashboard(q, vis, deps.clock)));
  app.get('/limitations', async (req, reply) => read(req, reply, (q) => readLimitations(q)));
  app.get<{ Params: { id: string } }>('/agents/:id', async (req, reply) => {
    if (!UUID.test(req.params.id)) return notFound(reply);
    return read(req, reply, (q, vis) => readAgentDetail(q, vis, req.params.id));
  });
  app.get<{ Params: { id: string } }>('/agents/:id/scope', async (req, reply) => {
    if (!UUID.test(req.params.id)) return notFound(reply);
    return read(req, reply, (q, vis) => readAgentScope(q, vis, req.params.id));
  });
  app.get<{ Params: { kind: string; id: string } }>('/assets/:kind/:id', async (req, reply) => {
    if (!UUID.test(req.params.id) || !['usecases', 'datasets', 'tools'].includes(req.params.kind)) return notFound(reply);
    return read(req, reply, (q, vis) => readAssetDetail(q, vis, req.params.kind as AssetKind, req.params.id));
  });
  app.get('/audit', async (req, reply) => {
    const parsed = AuditQuerySchema.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: 'validation_error', details: fieldErrors(parsed.error) });
    return read(req, reply, (q, vis) => searchAudit(q, vis, auditFilterOf(parsed.data as AuditQuery)));
  });
  app.get('/denials', async (req, reply) => {
    const parsed = DenialsQuerySchema.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: 'validation_error', details: fieldErrors(parsed.error) });
    return read(req, reply, (q, vis) => listDenials(q, vis, { limit: parsed.data.limit, agentId: parsed.data.agent_id }));
  });
  app.get('/monitoring', async (req, reply) => {
    const s = await deps.requireSession(req, reply, { csrf: false });
    if (!s) return;
    const out = await withViewRead(db, async (q) => {
      const vis = await loadVisibility(q, s.account);
      if (!canViewMonitoring(vis)) return null;
      return readMonitoring(q, vis, deps.clock);
    });
    // A plain Requester has no use case and no monitoring role: the same refusal as any other view the role cannot open.
    if (!out) return reply.code(403).send({ error: 'MONITORING_NOT_AVAILABLE', explanation: 'Monitoring is available to Administrators, Reviewers, Auditors and Accountable Owners.' });
    return reply.code(200).send(out);
  });
  // Alerts the viewer may see, for the Governance and Agent views.
  app.get('/alerts', async (req, reply) => read(req, reply, (q, vis) => listAlerts(q, vis, { activeOnly: true, limit: 50 })));
  // --- writes: session, CSRF, Origin and JSON (enforced by the plugin hook and requireSession) -------------------------------------------------------
  app.post<{ Params: { id: string } }>('/alerts/:id/status', async (req, reply) => {
    const s = await deps.requireSession(req, reply, { csrf: true });
    if (!s) return;
    if (!UUID.test(req.params.id)) return notFound(reply);
    const parsed = AlertStatusBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'validation_error', details: fieldErrors(parsed.error) });
    if (!s.account.roles.some((r) => (ALERT_STATUS_ROLES as readonly string[]).includes(r))) {
      await bestEffortAudit(db, { actorId: s.account.id, actorType: 'USER', action: 'ALERT_STATUS_REJECTED', resourceType: 'ALERT', resourceId: req.params.id, payload: { rejection: 'ALERT_STATUS_NOT_AUTHORIZED' } });
      return reply.code(403).send({ error: 'ALERT_STATUS_NOT_AUTHORIZED', explanation: 'Only a Reviewer or an Administrator can set an Alert status.' });
    }
    const r = await changeAlertStatus({ db, clock: deps.clock }, s.account, req.params.id, parsed.data.status, parsed.data.reason);
    return reply.code(r.status).send(r.body);
  });
  app.post('/monitoring/config', async (req, reply) => {
    const s = await deps.requireSession(req, reply, { csrf: true });
    if (!s) return;
    if (!s.account.roles.includes('Administrator')) {
      await bestEffortAudit(db, { actorId: s.account.id, actorType: 'USER', action: 'MONITORING_CONFIG_REJECTED', resourceType: 'MONITORING_CONFIG', resourceId: 'monitoring', reasonCode: 'GOVERNANCE_NOT_AUTHORIZED', payload: { required_any_of: ['Administrator'] } });
      return reply.code(403).send({ error: 'GOVERNANCE_NOT_AUTHORIZED', explanation: 'Only an Administrator can change the monitoring configuration.' });
    }
    const r = await editMonitoringConfig({ db, config: deps.config, clock: deps.clock }, s.account, req.body);
    if (r.retryAfter) reply.header('Retry-After', String(r.retryAfter));
    return reply.code(r.status).send(r.body);
  });
}
