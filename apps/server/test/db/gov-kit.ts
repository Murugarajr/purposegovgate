import { IDS, type Harness } from './harness';
import { GOV, type refundKit } from './refund-kit';

export const RULE_ID = 'RULE-FINANCIAL-APPROVAL';
export const PERM_REFUND = '00000000-0000-4000-8000-000000000203';
export const PERM_TICKETS = '00000000-0000-4000-8000-000000000201';

/** Helpers for the S3 governance tests. Everything that is a mutation goes through the real HTTP endpoints. */
export function govKit(h: Harness, k: ReturnType<typeof refundKit>) {
  let n = 0;
  const nextPolicyVersion = () => `test-${Date.now()}-${n++}`;
  async function config(who = 'demo-admin') {
    const r = await k.api(who, 'GET', '/api/v1/governance/config');
    if (r.status !== 200) throw new Error(`config read failed: ${r.status} ${r.text}`);
    return r.json as { config_version: number; document: any };
  }
  /** Reads the current document, lets `mutate` edit a copy, and submits it with the version it was based on. */
  async function apply(mutate: (doc: any) => void, opts: { reason?: string; who?: string; bumpPolicy?: boolean; base?: number } = {}) {
    const cur = await config();
    const doc = structuredClone(cur.document);
    mutate(doc);
    if (opts.bumpPolicy) doc.policy_version = nextPolicyVersion();
    return k.gov(opts.who ?? 'demo-admin', 'config/apply', { base_config_version: opts.base ?? cur.config_version, reason: opts.reason ?? 'test change', document: doc });
  }
  const rule = (doc: any, id = RULE_ID) => doc.policy_rules.find((r: any) => r.rule_id === id);
  const newRule = (id: string, scope: Record<string, string>, enforcement: Record<string, string> = { effect: 'REQUIRE_APPROVAL', approver_role: 'LEGAL_OWNER' }) => ({
    rule_id: id, revision: 1, documentation: `Test rule ${id}.`, enforcement,
    scope: { agent: '*', use_case: '*', purpose: '*', resource: '*', operation: '*', environment: '*', ...scope },
  });
  /** Restores the seeded governance state directly in the database. Test cleanup only, never the behavior under test. */
  async function resetBaseline() {
    await k.govern(`
      delete from policy_rules where rule_id <> '${RULE_ID}';
      update policy_rules set revision = 1, scope_agent = '*', scope_use_case = '*', scope_purpose = '*', scope_resource = '*', scope_operation = 'FINANCIAL', scope_environment = '*',
        enforcement = '{"effect":"REQUIRE_APPROVAL","approver_role":"BUSINESS_OWNER"}', documentation = 'Financial operations are high-impact actions and need approval from the Business Owner.'
        where rule_id = '${RULE_ID}';
      insert into policy_rules (rule_id, revision, scope_agent, scope_use_case, scope_purpose, scope_resource, scope_operation, scope_environment, enforcement, documentation)
        select '${RULE_ID}', 1, '*', '*', '*', '*', 'FINANCIAL', '*', '{"effect":"REQUIRE_APPROVAL","approver_role":"BUSINESS_OWNER"}', 'Financial operations are high-impact actions and need approval from the Business Owner.'
        where not exists (select 1 from policy_rules where rule_id = '${RULE_ID}');
      delete from policy_versions where version <> '1.0.0';
      update permissions set status = 'ACTIVE' where id in ('${PERM_REFUND}', '${PERM_TICKETS}');
      update tools set status = 'ACTIVE' where id in ('${IDS.refundTool}', '${IDS.draftTool}');
      update agents set status = 'ACTIVE' where id = '${IDS.agent}';
      update vendors set status = 'ACTIVE'; update models set status = 'ACTIVE'; update datasets set status = 'ACTIVE';
      update use_cases set status = 'ACTIVE', risk_tier = 'HIGH' where id = '${GOV.useCase}';
      update use_case_owners set account_id = '${GOV.acct.business}' where use_case_id = '${GOV.useCase}' and role = 'BUSINESS_OWNER';
      update suspensions set resumed_by = '${GOV.acct.admin}', resumed_at = now(), resume_reason = 'test reset' where resumed_at is null;
      update risk_tier_proposals set status = 'REJECTED' where status = 'PENDING';
    `);
  }
  /** Removes the extra accounts some tests create, so later files (and operator.seed's count of 8) see the seeded state. */
  async function removeTestAccounts() {
    const names = `'second-business-owner','no-role-user','admin-reviewer','second-legal'`;
    await k.govern(`
      delete from risk_tier_proposals where proposed_by_account in (select id from accounts where username in (${names})) or decided_by_account in (select id from accounts where username in (${names}));
      delete from use_case_owners where account_id in (select id from accounts where username in (${names}));
      delete from sessions where account_id in (select id from accounts where username in (${names}));
      delete from accounts where username in (${names});`);
  }
  const count = async (sqlText: string, params: unknown[] = []) => Number((await h.owner<{ n: string }>(sqlText, params))[0]!.n);
  const auditCount = (where = 'true') => count(`select count(*) n from audit_events where ${where}`);
  return { config, apply, rule, newRule, resetBaseline, removeTestAccounts, nextPolicyVersion, count, auditCount };
}
