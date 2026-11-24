import { admission } from '@pgg/core';
import { ApprovalDecisionBodySchema, DemoChatBodySchema, LoginBodySchema, fieldErrors, redactSecrets, type evaluate as defaultEvaluate } from '@pgg/core';
import { runRelease } from '../execute/release';
import { hostedStateOf } from '../intake/status';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { decideApproval, listApprovalTasks } from '../approvals/approvals';
import { AuditWriteError } from '../audit/audit';
import { EXPORT_ROLES, exportEvidence } from '../export/evidence';
import { bestEffortAudit } from '../audit/audit';
import { requesterHandle } from '../security/handle';
import { expiryOf } from '../governance/read';
import { serverNow } from '../time';
import { registerGovernanceRoutes } from './governance';
import { registerViewRoutes } from './views';
import { loadVisibility, requestVisible } from '../views/visibility';
import type { Clock } from '../time';
import {
  SESSION_ABSOLUTE_HOURS,
  authenticateIntegration,
  createSession,
  deleteSession,
  deleteSessionByCookie,
  issueRequesterRef,
  loadSession,
  type SessionInfo,
} from '../auth/auth';
import type { AppConfig } from '../config/env';
import type { Db } from '../db/pool';
import { safeEqual } from '../security/hash';
import { verifyPassword } from '../security/passwords';
import { createLoginThrottle, type LoginThrottle } from '../security/login-throttle';
import { refuseFenced } from './fenced';

declare module 'fastify' {
  interface FastifyRequest {
    session?: SessionInfo;
  }
}

const VIEW_FINDINGS_ROLES = new Set(['Administrator', 'Auditor', 'Reviewer']);

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Defense in depth: the requester handle is correlation metadata and must never reach the browser, even if the agent echoed it. */
function stripHandle(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripHandle);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'requester_handle' && k !== 'handle').map(([k, x]) => [k, stripHandle(x)]));
  return v;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface HumanRouteDeps {
  db: Db;
  config: AppConfig;
  fetchImpl: typeof fetch;
  clock?: Clock;
  evaluate?: typeof defaultEvaluate;
  /** Test seam: the login failure store. A fresh one per registration otherwise. */
  loginThrottle?: LoginThrottle;
  /** True while the server's heartbeat is fenced: state-changing requests are refused with 503. Absent means never fenced. */
  isFenced?: () => boolean;
}

/**
 * Human API (/api/v1). Authentication is the HttpOnly session cookie. State-changing requests also need the CSRF token, an
 * allowed Origin, and a JSON content type (R9.2, R9.10). Nothing here ever returns an integration key, requester reference,
 * MCP token or provider key to the browser (R17.1).
 */
export async function humanRoutes(app: FastifyInstance, deps: HumanRouteDeps) {
  const { db, config } = deps;
  const throttle = deps.loginThrottle ?? createLoginThrottle(); // in memory only: addresses are never stored (R17.5)
  const fenced = deps.isFenced ?? (() => false);

  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!MUTATING.has(req.method)) return;
    // An integration credential (no session cookie) at the decision endpoint is an Agent principal. The handler refuses and
    // records it (R12.5), so the Origin check, which protects cookie sessions, must not hide it behind a generic 403.
    if (req.headers.authorization && !req.cookies?.[config.cookieName] && /\/approval-tasks\/[^/]+\/decision$/.test(req.url.split('?')[0]!)) {
      if (fenced()) return refuseFenced(reply);
      return;
    }
    const origin = req.headers.origin;
    if (!origin || !config.publicOrigins.includes(origin)) {
      return reply.code(403).send({ error: 'origin_not_allowed' });
    }
    if (!/^application\/json(\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
      return reply.code(415).send({ error: 'json_required' });
    }
    // Last, after the origin and content-type checks: every state-changing request (login and logout included, they write sessions).
    if (fenced()) return refuseFenced(reply);
  });

  const requireSession = async (req: FastifyRequest, reply: FastifyReply, opts: { csrf: boolean }): Promise<SessionInfo | null> => {
    const session = await loadSession(db, config.sessionSecret, req.cookies[config.cookieName]);
    if (!session) {
      void reply.code(401).send({ error: 'unauthenticated' });
      return null;
    }
    if (opts.csrf) {
      const token = req.headers['x-csrf-token'];
      if (typeof token !== 'string' || !safeEqual(token, session.csrfSecret)) {
        void reply.code(403).send({ error: 'csrf_token_invalid' });
        return null;
      }
    }
    req.session = session;
    return session;
  };

  const cookieOptions = {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: 'strict' as const,
    path: '/',
    maxAge: SESSION_ABSOLUTE_HOURS * 3600,
  };

  const sessionBody = async (s: SessionInfo) => {
    const sys = await db.selectFrom('system_state').select(['environment_generation', 'mode']).executeTakeFirst();
    return {
      account: { id: s.account.id, username: s.account.username, displayName: s.account.displayName, roles: s.account.roles },
      csrfToken: s.csrfSecret,
      environmentGeneration: sys?.environment_generation ?? null,
      /** True while the environment is in Reset Maintenance Mode: views are read-only and every change is refused (R29.10). A flag in an existing body, not a route (O-03). */
      maintenance: sys?.mode === 'MAINTENANCE',
    };
  };

  // --- login, logout, session ---------------------------------------------------------------------------------------
  app.post('/login', async (req, reply) => {
    const parsed = LoginBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'validation_error', details: fieldErrors(parsed.error) });
    const { username, password } = parsed.data;
    const key = `${username}|${req.ip}`;
    // Decided before any account lookup, the same way for every username, so it adds no account-existence signal.
    const admitted = throttle.admit(key, Date.now());
    if (admitted.kind === 'throttled') {
      return reply.code(429).header('Retry-After', String(admitted.retryAfterSeconds)).send({ error: 'too_many_attempts' });
    }
    const { account, ok } = await (async () => {
      const found = await db.selectFrom('accounts').selectAll().where('username', '=', username).where('active', '=', true).executeTakeFirst();
      return { account: found, ok: await verifyPassword(found?.password_hash ?? null, password) };
    })().catch((err: unknown) => {
      throttle.settle(admitted.ticket, 'aborted', Date.now()); // no outcome: not counted as a failure
      throw err;
    });
    if (!account || !ok) {
      throttle.settle(admitted.ticket, 'failure', Date.now());
      return reply.code(401).send({ error: 'invalid_credentials' });
    }
    throttle.settle(admitted.ticket, 'success', Date.now());
    await deleteSessionByCookie(db, config.sessionSecret, req.cookies[config.cookieName]); // rotate: never reuse a pre-login id
    const created = await createSession(db, config.sessionSecret, account.id);
    reply.setCookie(config.cookieName, created.id, cookieOptions);
    const s: SessionInfo = {
      idHash: '',
      csrfSecret: created.csrfSecret,
      account: { id: account.id, username: account.username, displayName: account.display_name, roles: account.roles },
    };
    return reply.code(200).send(await sessionBody(s));
  });

  app.post('/logout', async (req, reply) => {
    const s = await requireSession(req, reply, { csrf: true });
    if (!s) return;
    await deleteSession(db, s.idHash);
    reply.clearCookie(config.cookieName, { path: '/', httpOnly: true, secure: config.secureCookies, sameSite: 'strict' });
    return reply.code(200).send({ ok: true });
  });

  app.get('/session', async (req, reply) => {
    const s = await requireSession(req, reply, { csrf: false });
    if (!s) return;
    return reply.code(200).send(await sessionBody(s));
  });

  // --- demo console: server issues the Requester Session Reference and relays the turn to the agent ----------------------
  app.post('/demo/chat', async (req, reply) => {
    const s = await requireSession(req, reply, { csrf: true });
    if (!s) return;
    const parsed = DemoChatBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'validation_error', details: fieldErrors(parsed.error) });

    const sys = await db.selectFrom('system_state').select(['environment_generation', 'mode']).executeTakeFirst();
    if (!sys) return reply.code(503).send({ error: 'not_seeded' });
    if (!admission(sys.mode, 'REQUESTER_SESSION_ISSUE').admitted) return reply.code(503).send({ error: 'ENVIRONMENT_RESET_IN_PROGRESS' });
    // The demo agent holds exactly one credential. Only an ACTIVE integration that actually has one can be the demo's, so a registered but
    // not-yet-credentialed integration is never picked. If more than one qualifies the server cannot know which one the agent uses, so it refuses.
    const candidates = await db.selectFrom('integrations').select('id').where('status', '=', 'ACTIVE').where('key_hash', 'is not', null).orderBy('id').limit(2).execute();
    if (candidates.length === 0) return reply.code(503).send({ error: 'no_integration' });
    if (candidates.length > 1) return reply.code(503).send({ error: 'integration_ambiguous' });
    const integration = candidates[0]!;

    // The reference exists only server-side and on this internal hop. The browser never receives it (R9.12, R17.1).
    const requesterRef = await issueRequesterRef(db, {
      accountId: s.account.id,
      integrationId: integration.id,
      generation: sys.environment_generation,
    });
    try {
      const res = await deps.fetchImpl(`${config.agentUrl}/agent/v1/turns`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.agentInboundKey}` },
        body: JSON.stringify({
          message: parsed.data.message,
          requester_session_reference: requesterRef,
          environment_generation: sys.environment_generation,
          // Correlation only (never authorization). It stays on this internal hop and is not part of any digest.
          requester_handle: requesterHandle(config.handleSecret, { generation: sys.environment_generation, integrationId: integration.id, accountId: s.account.id }),
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const turn = (await res.json()) as unknown;
      if (!res.ok) return reply.code(502).send({ error: 'agent_error' });
      return reply.code(200).send({ turn: stripHandle(redactSecrets(turn)) });
    } catch {
      return reply.code(502).send({ error: 'agent_unreachable' });
    }
  });

  // --- approval queue and decisions (S2) -----------------------------------------------------------------------------
  app.get('/approval-tasks', async (req, reply) => {
    const s = await requireSession(req, reply, { csrf: false });
    if (!s) return;
    return reply.code(200).send({ tasks: await listApprovalTasks(db, s.account, deps.clock) });
  });

  app.post<{ Params: { id: string } }>('/approval-tasks/:id/decision', async (req, reply) => {
    const session = await loadSession(db, config.sessionSecret, req.cookies[config.cookieName]);
    if (!session) {
      // R12.5: an Agent principal can never approve. A valid integration credential here is recognised and refused, and recorded.
      const agent = await authenticateIntegration(db, req.headers.authorization);
      if (agent) {
        await bestEffortAudit(db, {
          actorId: agent.agentId, actorType: 'AGENT', action: 'APPROVAL_DECISION_REJECTED', resourceType: 'APPROVAL_TASK', resourceId: req.params.id,
          reasonCode: 'APPROVER_NOT_ELIGIBLE', payload: { reason: 'agent principal' },
        });
        return reply.code(403).send({ error: 'APPROVER_NOT_ELIGIBLE' });
      }
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    const token = req.headers['x-csrf-token'];
    if (typeof token !== 'string' || !safeEqual(token, session.csrfSecret)) return reply.code(403).send({ error: 'csrf_token_invalid' });
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = ApprovalDecisionBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'validation_error', details: fieldErrors(parsed.error) });
    const result = await decideApproval(
      { db, config, clock: deps.clock },
      { actor: session.account, taskId: req.params.id, decision: parsed.data.decision, requestDigestHex: parsed.data.request_digest, hasComment: !!parsed.data.comment },
    );
    if (result.retryAfter) reply.header('Retry-After', String(result.retryAfter));
    return reply.code(result.httpStatus).send(result.body);
  });

  // --- governance mutations and reads (S3). Same session, CSRF, Origin and JSON rules as everything above. ----------------------
  registerGovernanceRoutes(app, { db, config, clock: deps.clock, requireSession });
  // --- S5 views: dashboard, agent detail and scope, audit search, recorded policy denials, monitoring, alert status, limitations. Read through the narrower view role. ---
  registerViewRoutes(app, { db, config, clock: deps.clock, requireSession });

  // --- per-request evidence export (R19) -----------------------------------------------------------------------------------
  app.post<{ Params: { id: string } }>('/requests/:id/export', async (req, reply) => {
    const s = await requireSession(req, reply, { csrf: true });
    if (!s) return;
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not_found' });
    if (!s.account.roles.some((r) => EXPORT_ROLES.has(r))) {
      await bestEffortAudit(db, { actorId: s.account.id, actorType: 'USER', action: 'EVIDENCE_EXPORT_REJECTED', resourceType: 'ACTION_REQUEST', resourceId: req.params.id, requestId: req.params.id, payload: { reason: 'role' } });
      return reply.code(403).send({ error: 'export_forbidden' });
    }
    try {
      const out = await exportEvidence(db, req.params.id, { id: s.account.id, displayName: s.account.displayName, roles: s.account.roles });
      return reply.code(out.httpStatus).header('Content-Disposition', 'attachment; filename="evidence-bundle.json"').send(out.body);
    } catch (err) {
      if (err instanceof AuditWriteError) return reply.code(503).send({ error: 'AUDIT_WRITE_FAILED' }); // no audit record, no bundle
      throw err;
    }
  });

  // --- Output Release Request for the Requester's own preview (R32.11). Session, CSRF and Origin like every state-changing route. Served only from the
  // stored result; this route has no path to the model adapter (design 3.7). The Requester sees only their own requests.
  app.post<{ Params: { id: string } }>('/requests/:id/release', async (req, reply) => {
    const s = await requireSession(req, reply, { csrf: true });
    if (!s) return;
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not_found' });
    reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache'); // every response that may carry protected output (R32.18)
    const result = await runRelease({ db, config, clock: deps.clock, evaluate: deps.evaluate }, { caller: { kind: 'REQUESTER', accountId: s.account.id }, requestId: req.params.id });
    if (result.kind === 'response-only') {
      if (result.audit) await bestEffortAudit(db, result.audit);
      if (result.retryAfter) reply.header('Retry-After', String(result.retryAfter));
      return reply.code(result.httpStatus === 401 ? 404 : result.httpStatus).send(result.body);
    }
    return reply.code(200).send(result.output ? { ...result.body, output: result.output } : result.body);
  });
  // --- the Demonstration Outbox (R28.6): a read of the local fixture. Nothing in it was ever sent. Entries are plain text. --------------------------------------
  app.get('/outbox', async (req, reply) => {
    const s = await requireSession(req, reply, { csrf: false });
    if (!s) return;
    const vis = await loadVisibility(db, s.account); // the one definition of what this person may see (D6): all roles, assigned use cases, or only their own requests
    const rows = await sql<{ message_id: string; request_id: string; body: string; created_at: Date; synthetic: boolean; delivered: boolean }>`
      select m.message_id, m.request_id, m.body, m.created_at, m.synthetic, m.delivered
      from customer_messages_demo m join action_requests r on r.id = m.request_id join agents ag on ag.id = r.agent_id
      where ${requestVisible(vis)}
      order by m.created_at desc, m.message_id limit 50`.execute(db);
    return reply.code(200).send({
      label: 'Synthetic demonstration messages. Nothing here was sent or delivered to anyone.',
      entries: rows.rows.map((m) => ({ id: m.message_id, requestId: m.request_id, body: m.body, createdAt: m.created_at, synthetic: m.synthetic, delivered: m.delivered })),
    });
  });
  // --- requests and audit timeline ------------------------------------------------------------------------------------
  app.get('/requests', async (req, reply) => {
    const s = await requireSession(req, reply, { csrf: false });
    if (!s) return;
    const vis = await loadVisibility(db, s.account);
    const r = await sql<{
      id: string;
      status: string;
      primary_reason_code: string | null;
      action_type: string;
      created_at: Date;
      requester_name: string | null;
      decision: string | null;
      resource_name: string | null;
      previous_status: string | null;
      task_status: string | null;
      task_expires: Date | null;
      appr_status: string | null;
      appr_expires: Date | null;
      action_class: string;
      dispatched_at: Date | null;
    }>`
      select r.id, r.status, r.primary_reason_code, r.action_type, r.created_at, r.action_class, r.dispatched_at, a.display_name as requester_name, d.decision,
             coalesce(ds.name, t.name) as resource_name, r.previous_status,
             tk.status as task_status, tk.expires_at as task_expires, ap.status as appr_status, ap.expires_at as appr_expires
      from action_requests r
        left join approval_tasks tk on tk.request_id = r.id
        left join approvals ap on ap.request_id = r.id
        left join decisions d on d.request_id = r.id and d.kind = 'INITIAL'
        left join accounts a on a.id = r.requester_account_id
        left join datasets ds on ds.id = r.resource_id
        left join tools t on t.id = r.resource_id
        join agents ag on ag.id = r.agent_id
      where ${requestVisible(vis)}
      order by r.created_at desc limit 50
    `.execute(db);
    const now = await serverNow(db, deps.clock);
    return reply.code(200).send({
      requests: r.rows.map((x) => ({
        id: x.id,
        status: x.status,
        // Display only: derived from the stored expiry time and server time. The stored status above is what is recorded.
        expiry: expiryOf(x, now),
        decision: x.decision,
        primaryReasonCode: x.primary_reason_code,
        actionType: x.action_type,
        resourceName: x.resource_name,
        requester: x.requester_name,
        createdAt: x.created_at,
        hostedState: hostedStateOf({ status: x.status, actionClass: x.action_class, dispatchedAt: x.dispatched_at }, config.modelTimeoutMs, now),
      })),
    });
  });

  app.get<{ Params: { id: string } }>('/requests/:id/timeline', async (req, reply) => {
    const s = await requireSession(req, reply, { csrf: false });
    if (!s) return;
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not_found' });
    const reqRow = await sql<{
      id: string;
      status: string;
      primary_reason_code: string | null;
      action_type: string;
      created_at: Date;
      requester_account_id: string | null;
      requester_name: string | null;
      decision: string | null;
      policy_version: string | null;
      resource_name: string | null;
      previous_status: string | null;
      task_status: string | null;
      task_expires: Date | null;
      appr_status: string | null;
      appr_expires: Date | null;
      action_class: string;
      dispatched_at: Date | null;
    }>`
      select r.id, r.status, r.primary_reason_code, r.action_type, r.created_at, r.requester_account_id, r.action_class, r.dispatched_at, a.display_name as requester_name,
             d.decision, d.policy_version, coalesce(ds.name, t.name) as resource_name, r.previous_status,
             tk.status as task_status, tk.expires_at as task_expires, ap.status as appr_status, ap.expires_at as appr_expires
      from action_requests r
        left join approval_tasks tk on tk.request_id = r.id
        left join approvals ap on ap.request_id = r.id
        left join decisions d on d.request_id = r.id and d.kind = 'INITIAL'
        left join accounts a on a.id = r.requester_account_id
        left join datasets ds on ds.id = r.resource_id
        left join tools t on t.id = r.resource_id
        join agents ag on ag.id = r.agent_id
      where r.id = ${req.params.id} and ${requestVisible(await loadVisibility(db, s.account))}
    `.execute(db);
    const row = reqRow.rows[0];
    // Same response whether the request is missing or not visible to this user (D6: all roles, assigned use cases, or only their own requests).
    if (!row) return reply.code(404).send({ error: 'not_found' });
    const showFindings = s.account.roles.some((r) => VIEW_FINDINGS_ROLES.has(r));
    const ev = await sql<{
      seq: string;
      ts: Date;
      actor_id: string;
      actor_type: string;
      action: string;
      resource_type: string;
      resource_id: string;
      decision: string | null;
      reason_code: string | null;
      policy_version: string | null;
      findings: unknown;
      payload_summary: unknown;
    }>`
      select seq::text, ts, actor_id, actor_type, action, resource_type, resource_id, decision, reason_code, policy_version, findings, payload_summary
      from audit_events where request_id = ${req.params.id} order by audit_events.seq
    `.execute(db);
    return reply.code(200).send({
      request: {
        id: row.id,
        status: row.status,
        expiry: expiryOf(row, await serverNow(db, deps.clock)), // display only, see /requests
        decision: row.decision,
        primaryReasonCode: row.primary_reason_code,
        actionType: row.action_type,
        resourceName: row.resource_name,
        requester: row.requester_name,
        policyVersion: row.policy_version,
        createdAt: row.created_at,
        hostedState: hostedStateOf({ status: row.status, actionClass: row.action_class, dispatchedAt: row.dispatched_at }, config.modelTimeoutMs, new Date()),
      },
      orderingNote: 'Events are listed in sequence-number (allocation) order. Within one request this equals commit order.',
      events: ev.rows.map((e) => ({
        seq: e.seq,
        ts: e.ts,
        actorId: e.actor_id,
        actorType: e.actor_type,
        action: e.action,
        resourceType: e.resource_type,
        resourceId: e.resource_id,
        decision: e.decision,
        reasonCode: e.reason_code,
        policyVersion: e.policy_version,
        findings: showFindings ? e.findings : undefined,
        summary: redactSecrets(e.payload_summary),
      })),
    });
  });
}
