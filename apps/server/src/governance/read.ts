import { actionsNeedingApproval, type ApprovalAction } from '@pgg/core';
import { sql } from 'kysely';
import type { Actor } from '../approvals/approvals';
import type { Db } from '../db/pool';
import { serverNow, type Clock } from '../time';
import { exportGovernanceDoc, latestConfigVersion } from './config-state';

/** Roles that may open the Governance actions view at all. What each sees inside it is filtered per object. */
export const GOVERNANCE_VIEW_ROLES = ['Administrator', 'Reviewer', 'Security Owner', 'Business Owner', 'Data Owner', 'Legal Owner'];
const LIMIT = 50;

/** One consistent snapshot, read without any governance lock. These are reads: they never change state and never authorize anything. */
async function snapshot<T>(db: Db, fn: (q: Db) => Promise<T>): Promise<T> {
  return db.transaction().setIsolationLevel('repeatable read').execute((trx) => fn(trx as unknown as Db));
}

/** `GET /governance/config` (Administrator): the document an edit starts from, and the version it is based on. */
export function readConfig(db: Db) {
  return snapshot(db, async (q) => ({ config_version: await latestConfigVersion(q), document: await exportGovernanceDoc(q) }));
}

export interface GovernanceState {
  serverTime: string;
  configVersion: number;
  useCases: { id: string; name: string; status: string; riskTier: string; version: number; owners: Record<string, { id: string; name: string } | null> }[];
  agents: { id: string; name: string; status: string; useCaseId: string }[];
  /**
   * `open` is true only while the suspension is CURRENTLY ENFORCING and can be resumed. For an agent, enforcement is the agent's own status
   * (SUSPENDED); the row is the record of who suspended it and why. If the agent was retired while suspended, the row is kept as history
   * (`resumedAt` stays null: it was never resumed), `open` is false and `superseded` is true. For an Action Category the open row IS the marker.
   */
  suspensions: { id: string; targetType: string; agentId: string | null; useCaseId: string | null; operation: string | null; reason: string; suspendedBy: string; suspendedAt: string; resumedAt: string | null; open: boolean; superseded: boolean }[];
  suspensionRequests: { id: string; targetType: string; agentId: string | null; useCaseId: string; operation: string | null; reason: string; requestedBy: string; requestedAt: string; status: string; mine: boolean }[];
  permissions: { id: string; agentId: string; agent: string; resource: string; operation: string; purpose: string; validUntil: string; status: string }[];
  proposals: { id: string; useCaseId: string; useCase: string; fromTier: string; toTier: string; reason: string; baseRevision: number; digest: string; proposedBy: string; expiresAt: string; status: string; mine: boolean }[];
  blocked: { requestId: string; agent: string; resource: string | null; useCaseId: string; previousStatus: string | null; createdAt: string; causes: { causeId: string; kind: string; entityId: string; configVersion: number | null; reasons: string[] }[]; expiresAt: string | null; expiryReached: boolean }[];
  accounts: { id: string; name: string; roles: string[] }[];
  /** R7.3: the actions of each use case that will require human approval today, from the facts the policy engine uses. The tier is not one of them. Administrators only. */
  tierGuidance: { useCaseId: string; actions: ApprovalAction[] }[];
  /**
   * R2.3 Integrations, Administrator only. Never a key or a key hash: `credential` is only ISSUED or NOT_ISSUED. `metadataRecorded` is false for an
   * operator-seeded row whose version or owner was never recorded (shown as "not recorded", never guessed). Integrations are not part of the governance document.
   */
  integrations: { id: string; name: string; description: string; agentId: string; agent: string; vendorId: string | null; vendor: string | null; version: string | null; ownerId: string | null; owner: string | null; status: string; credential: 'ISSUED' | 'NOT_ISSUED'; registeredVia: 'APPLICATION' | 'OPERATOR_SEED'; metadataRecorded: boolean }[];
  vendors: { id: string; name: string; status: string }[];
}

/**
 * `GET /governance/state`. Object-level filtering from the current account and owner assignments, redacted to what the view needs,
 * every list bounded. Authorization is read fresh on every call (the caller passes the session's account, which was loaded from the
 * database for this request).
 */
export async function readGovernanceState(db: Db, who: Actor, clock?: Clock): Promise<GovernanceState> {
  const admin = who.roles.includes('Administrator');
  const reviewer = who.roles.includes('Reviewer');
  return snapshot(db, async (q) => {
    const now = await serverNow(q, clock);
    const mine = (await sql<{ use_case_id: string; role: string }>`select use_case_id, role from use_case_owners where account_id = ${who.id}`.execute(q)).rows;
    const myUc = new Set(mine.map((m) => m.use_case_id));
    const mySecurity = new Set(mine.filter((m) => m.role === 'SECURITY_OWNER').map((m) => m.use_case_id));
    const seesUc = (id: string) => admin || reviewer || myUc.has(id);
    const names = new Map((await sql<{ id: string; display_name: string; roles: string[] }>`select id, display_name, roles from accounts`.execute(q)).rows.map((a) => [a.id, a]));
    const nm = (id: string | null) => (id ? names.get(id)?.display_name ?? 'unknown' : 'unassigned');

    const ucRows = (await sql<{ id: string; name: string; status: string; risk_tier: string; version: number }>`select id, name, status, risk_tier, version from use_cases order by name`.execute(q)).rows.filter((u) => seesUc(u.id));
    const owners = (await sql<{ use_case_id: string; role: string; account_id: string }>`select use_case_id, role, account_id from use_case_owners`.execute(q)).rows;
    const agentRows = (await sql<{ id: string; name: string; status: string; use_case_id: string }>`select id, name, status, use_case_id from agents order by name`.execute(q)).rows.filter((a) => seesUc(a.use_case_id));
    const allAgentStatus = new Map((await sql<{ id: string; status: string }>`select id, status from agents`.execute(q)).rows.map((a) => [a.id, a.status]));
    const agentName = new Map(agentRows.map((a) => [a.id, a.name]));
    const agentUc = new Map(agentRows.map((a) => [a.id, a.use_case_id]));

    const suspensions = (await sql<any>`select * from suspensions order by suspended_at desc limit ${LIMIT * 2}`.execute(q)).rows
      .filter((s: any) => seesUc(s.use_case_id ?? agentUc.get(s.agent_id) ?? ''))
      .slice(0, LIMIT);
    const reqs = (await sql<any>`select * from suspension_requests order by requested_at desc limit ${LIMIT * 2}`.execute(q)).rows
      .filter((r: any) => admin || mySecurity.has(r.use_case_id) || r.requested_by === who.id)
      .slice(0, LIMIT);
    const perms = admin
      ? (await sql<any>`select p.id, p.agent_id, p.operation, p.purpose, p.valid_until, p.status, coalesce(ds.name, t.name) as resource from permissions p left join datasets ds on ds.id = p.resource_id left join tools t on t.id = p.resource_id order by p.id limit ${LIMIT * 2}`.execute(q)).rows
      : [];
    const props = admin || reviewer
      ? (await sql<any>`select p.*, u.name as use_case from risk_tier_proposals p join use_cases u on u.id = p.use_case_id order by p.created_at desc limit ${LIMIT}`.execute(q)).rows
      : [];

    // Blocked requests are routed to the use case's Security Owner, Reviewers and Administrators (R30.8, R30.9).
    const canBlocked = (uc: string) => admin || reviewer || mySecurity.has(uc);
    const blockedRows = (
      await sql<any>`
        select r.id, r.agent_id, r.previous_status, r.created_at, coalesce(ds.name, t.name) as resource, a.use_case_id,
               tk.expires_at as task_expires, ap.expires_at as appr_expires, tk.status as task_status, ap.status as appr_status
        from action_requests r
          join agents a on a.id = r.agent_id
          left join datasets ds on ds.id = r.resource_id left join tools t on t.id = r.resource_id
          left join approval_tasks tk on tk.request_id = r.id left join approvals ap on ap.request_id = r.id
        where r.status = 'BLOCKED_PENDING_REVIEW' order by r.created_at limit ${LIMIT * 2}`.execute(q)
    ).rows.filter((b: any) => canBlocked(b.use_case_id)).slice(0, LIMIT);
    const causeRows = blockedRows.length
      ? (await sql<{ request_id: string; kind: string; findings: any; created_at: Date; id: string }>`select request_id, kind, findings, created_at, id from decisions where request_id = any(${blockedRows.map((b: any) => b.id)}::uuid[]) and kind = 'REEVAL_APPLICABILITY' order by created_at, id`.execute(q)).rows
      : [];
    const causesOf = (id: string) => {
      let out: any[] = [];
      for (const d of causeRows.filter((c) => c.request_id === id)) {
        if ((d.findings ?? []).some((f: any) => f.code === 'APPLICABILITY_CLEARED')) out = [];
        for (const f of d.findings ?? []) if (f.code === 'APPLICABILITY_BLOCK') out.push({ causeId: f.cause_id, kind: f.kind, entityId: f.entity_id, configVersion: f.config_version, reasons: f.reasons });
      }
      return out;
    };

    const tierGuidance = admin
      ? await (async () => {
          const tools = (await sql<{ id: string; name: string; operation: string; risk_level: string; use_case_id: string }>`
            select t.id, t.name, t.operation, t.risk_level, a.use_case_id from tools t join use_case_assets a on a.asset_type = 'TOOL' and a.asset_id = t.id where t.status = 'ACTIVE'`.execute(q)).rows;
          const rules = (await sql<{ rule_id: string; scope_use_case: string; scope_resource: string; scope_operation: string; enforcement: { effect?: string } }>`
            select rule_id, scope_use_case, scope_resource, scope_operation, enforcement from policy_rules`.execute(q)).rows;
          return ucRows.map((u) => ({
            useCaseId: u.id,
            actions: actionsNeedingApproval(
              tools.filter((t) => t.use_case_id === u.id).map((t) => ({ id: t.id, name: t.name, operation: t.operation, riskLevel: t.risk_level })),
              rules.map((r) => ({ ruleId: r.rule_id, scopeUseCase: r.scope_use_case, scopeResource: r.scope_resource, scopeOperation: r.scope_operation, effect: r.enforcement?.effect ?? '' })),
              u.id,
            ),
          }));
        })()
      : [];
    const integrations = admin
      ? (await sql<{ id: string; name: string; description: string; agent_id: string; agent: string; vendor_id: string | null; vendor: string | null; version: string | null; owner_account_id: string | null; status: string; has_credential: boolean; registered_by: string | null }>`
          select i.id, i.name, i.description, i.agent_id, a.name as agent, i.vendor_id, v.name as vendor, i.version, i.owner_account_id, i.status, (i.key_hash is not null) as has_credential, i.registered_by
          from integrations i join agents a on a.id = i.agent_id left join vendors v on v.id = i.vendor_id order by i.name, i.id limit ${LIMIT}`.execute(q)).rows
      : [];
    const vendors = admin ? (await sql<{ id: string; name: string; status: string }>`select id, name, status from vendors order by name limit ${LIMIT}`.execute(q)).rows : [];
    return {
      serverTime: now.toISOString(),
      configVersion: await latestConfigVersion(q),
      useCases: ucRows.map((u) => ({
        id: u.id, name: u.name, status: u.status, riskTier: u.risk_tier, version: u.version,
        owners: Object.fromEntries(['BUSINESS_OWNER', 'DATA_OWNER', 'SECURITY_OWNER', 'LEGAL_OWNER'].map((role) => {
          const o = owners.find((x) => x.use_case_id === u.id && x.role === role);
          return [role, o ? { id: o.account_id, name: nm(o.account_id) } : null];
        })),
      })),
      agents: agentRows.map((a) => ({ id: a.id, name: a.name, status: a.status, useCaseId: a.use_case_id })),
      suspensions: suspensions.map((s: any) => ({
        id: s.suspension_id, targetType: s.target_type, agentId: s.agent_id, useCaseId: s.use_case_id ?? agentUc.get(s.agent_id) ?? null, operation: s.operation, reason: s.reason,
        suspendedBy: nm(s.suspended_by), suspendedAt: new Date(s.suspended_at).toISOString(), resumedAt: s.resumed_at ? new Date(s.resumed_at).toISOString() : null,
        open: !s.resumed_at && !(s.target_type === 'AGENT' && allAgentStatus.get(s.agent_id) !== 'SUSPENDED'),
        superseded: !s.resumed_at && s.target_type === 'AGENT' && allAgentStatus.get(s.agent_id) !== 'SUSPENDED',
      })),
      suspensionRequests: reqs.map((r: any) => ({
        id: r.id, targetType: r.target_type, agentId: r.agent_id, useCaseId: r.use_case_id, operation: r.operation, reason: r.reason, requestedBy: nm(r.requested_by),
        requestedAt: new Date(r.requested_at).toISOString(), status: r.status, mine: r.requested_by === who.id,
      })),
      permissions: perms.map((p: any) => ({ id: p.id, agentId: p.agent_id, agent: agentName.get(p.agent_id) ?? p.agent_id, resource: p.resource ?? '', operation: p.operation, purpose: p.purpose, validUntil: new Date(p.valid_until).toISOString(), status: p.status })),
      proposals: props.map((p: any) => ({
        id: p.id, useCaseId: p.use_case_id, useCase: p.use_case, fromTier: p.from_tier, toTier: p.to_tier, reason: p.reason, baseRevision: p.base_revision,
        digest: Buffer.from(p.proposed_change_digest).toString('hex'), proposedBy: nm(p.proposed_by_account), expiresAt: new Date(p.expires_at).toISOString(), status: p.status, mine: p.proposed_by_account === who.id,
      })),
      blocked: blockedRows.map((b: any) => {
        const exp = b.previous_status === 'AUTHORIZED' ? b.appr_expires : b.task_expires;
        return {
          requestId: b.id, agent: agentName.get(b.agent_id) ?? b.agent_id, resource: b.resource ?? null, useCaseId: b.use_case_id, previousStatus: b.previous_status,
          createdAt: new Date(b.created_at).toISOString(), causes: causesOf(b.id), expiresAt: exp ? new Date(exp).toISOString() : null, expiryReached: !!exp && new Date(exp).getTime() <= now.getTime(),
        };
      }),
      // The Administrator's owner-reassignment form needs the people who hold an owner role. Names and roles only.
      tierGuidance,
      integrations: integrations.map((i) => ({
        id: i.id, name: i.name, description: i.description, agentId: i.agent_id, agent: i.agent, vendorId: i.vendor_id, vendor: i.vendor, version: i.version,
        ownerId: i.owner_account_id, owner: i.owner_account_id ? nm(i.owner_account_id) : null, status: i.status, credential: i.has_credential ? 'ISSUED' as const : 'NOT_ISSUED' as const,
        registeredVia: i.registered_by ? 'APPLICATION' as const : 'OPERATOR_SEED' as const, metadataRecorded: !!i.version && !!i.owner_account_id,
      })),
      vendors,
      accounts: admin ? [...names.values()].filter((a) => a.roles.some((r) => /Owner$/.test(r))).slice(0, 100).map((a) => ({ id: a.id, name: a.display_name, roles: a.roles })) : [],
    };
  });
}

export interface ExpiryLabel {
  /** Which period applies to the stored status. */
  kind: 'TASK' | 'APPROVAL';
  expiresAt: string;
  /** True once server time has reached `expiresAt`. DISPLAY ONLY: it is never an authorization input, never extends validity, and never says the sweeper has recorded anything. */
  reached: boolean;
}
export interface ExpiryColumns {
  status: string;
  previous_status: string | null;
  task_status: string | null;
  task_expires: Date | string | null;
  appr_status: string | null;
  appr_expires: Date | string | null;
}
/** The period a still-open request is waiting on (D6). The stored status is shown separately by the caller and is not changed here. */
export function expiryOf(r: ExpiryColumns, now: Date): ExpiryLabel | null {
  const base = r.status === 'BLOCKED_PENDING_REVIEW' ? r.previous_status : r.status;
  const mk = (kind: 'TASK' | 'APPROVAL', at: Date | string): ExpiryLabel => ({ kind, expiresAt: new Date(at).toISOString(), reached: new Date(at).getTime() <= now.getTime() });
  if (base === 'AWAITING_APPROVAL' && r.task_status === 'PENDING' && r.task_expires) return mk('TASK', r.task_expires);
  if (base === 'AUTHORIZED' && r.appr_status === 'APPROVED' && r.appr_expires) return mk('APPROVAL', r.appr_expires);
  return null;
}
