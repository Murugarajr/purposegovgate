import { MonitoringConfigBodySchema, MonitoringConfigSchema, PhraseListSchema, fieldErrors, monitoringConfigProblems, phraseVersionId, type MonitoringConfig } from '@pgg/core';
import type { Actor } from '../approvals/approvals';
import { insertAudit } from '../audit/audit';
import { GovernanceError, runGovernance, type GovDeps, type GovResult } from '../governance/common';
import { latestMonitoringConfig, latestPhraseList } from './settings';
// The Administrator-only monitoring configuration edit (D4): thresholds, windows, severities, synthetic costs, draft length bounds and the prohibited-phrase list. It uses the same
// conventions as every governance write: session, CSRF and Origin (in the route), exclusive L1 (`runGovernance`), a stale-base check, validation, one new immutable version per
// changed thing, and the audit event in the same transaction. A configuration edit never changes a Decision, an Approval or a Permission and invalidates nothing: existing Alerts keep
// the configuration version they recorded, and earlier draft checks and usage facts keep theirs. No policy invalidation is added because no requirement demands it.
/** The paths whose value differs, so the audit record names what changed without copying values. */
function changedPaths(a: unknown, b: unknown, path = ''): string[] {
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return JSON.stringify(a) === JSON.stringify(b) ? [] : [path];
  const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
  return [...keys].flatMap((k) => changedPaths((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], path ? `${path}.${k}` : k));
}
export async function editMonitoringConfig(deps: GovDeps, actor: Actor, rawBody: unknown): Promise<GovResult> {
  const parsed = MonitoringConfigBodySchema.safeParse(rawBody);
  if (!parsed.success) return { status: 400, body: { error: 'validation_error', details: fieldErrors(parsed.error) } };
  const body = parsed.data;
  // Validate the values before any lock is taken: a malformed document never waits for L1.
  const problems: { field: string; message: string }[] = [];
  let nextConfig: MonitoringConfig | null = null;
  let nextPhrases: string[] | null = null;
  if (body.config) {
    const c = MonitoringConfigSchema.safeParse(body.config.value);
    if (!c.success) problems.push(...fieldErrors(c.error).map((e) => ({ field: `config.value.${e.field}`, message: e.message })));
    else {
      nextConfig = c.data;
      problems.push(...monitoringConfigProblems(c.data).map((p) => ({ field: `config.value.${p.field}`, message: p.message })));
    }
  }
  if (body.phrases) {
    const p = PhraseListSchema.safeParse(body.phrases.value);
    if (!p.success) problems.push(...fieldErrors(p.error).map((e) => ({ field: `phrases.value${e.field === '(body)' ? '' : '.' + e.field}`, message: e.message })));
    else nextPhrases = p.data;
  }
  if (problems.length) return { status: 400, body: { error: 'validation_error', details: problems } };
  return runGovernance(deps, actor, { resourceType: 'MONITORING_CONFIG', resourceId: 'monitoring' }, async (trx, who) => {
    if (!who.roles.includes('Administrator')) {
      throw new GovernanceError(403, 'GOVERNANCE_NOT_AUTHORIZED', { explanation: 'Only an Administrator can change the monitoring configuration.' }, { action: 'MONITORING_CONFIG_REJECTED', resourceType: 'MONITORING_CONFIG', resourceId: 'monitoring' });
    }
    const out: Record<string, unknown> = {};
    if (body.config && nextConfig) {
      const cur = await latestMonitoringConfig(trx);
      if (cur.version !== body.config.base_version) throw new GovernanceError(409, 'CONFIG_VERSION_CONFLICT', { current_version: cur.version, explanation: 'The monitoring configuration changed after you loaded it. Reload and try again.' });
      const changed = changedPaths(cur.config, nextConfig);
      if (changed.length === 0) throw new GovernanceError(409, 'NO_CHANGE', { explanation: 'The values are the same as the current configuration. Nothing was changed.' });
      const version = cur.version + 1;
      await trx.insertInto('monitoring_config_versions').values({ version, config: JSON.stringify(nextConfig), created_by: who.id, reason: body.reason }).execute();
      await insertAudit(trx, {
        actorId: who.id, actorType: 'USER', action: 'MONITORING_CONFIG_CHANGED', resourceType: 'MONITORING_CONFIG', resourceId: String(version),
        payload: { from_version: cur.version, to_version: version, changed_paths: changed, reason: body.reason },
      });
      out.config_version = version;
      out.changed_paths = changed;
    }
    if (body.phrases && nextPhrases) {
      const cur = await latestPhraseList(trx);
      if (cur.version !== body.phrases.base_version) throw new GovernanceError(409, 'PHRASE_VERSION_CONFLICT', { current_version: cur.version, explanation: 'The prohibited-phrase list changed after you loaded it. Reload and try again.' });
      if (JSON.stringify(cur.phrases) === JSON.stringify(nextPhrases)) throw new GovernanceError(409, 'NO_CHANGE', { explanation: 'The list is the same as the current one. Nothing was changed.' });
      const version = cur.version + 1;
      await trx.insertInto('phrase_lists').values({ version, phrases: nextPhrases, created_by: who.id, reason: body.reason }).execute();
      const before = new Set(cur.phrases);
      const after = new Set(nextPhrases);
      await insertAudit(trx, {
        actorId: who.id, actorType: 'USER', action: 'PHRASE_LIST_CHANGED', resourceType: 'PHRASE_LIST', resourceId: phraseVersionId(version),
        payload: { from_version: phraseVersionId(cur.version), to_version: phraseVersionId(version), phrase_count: nextPhrases.length, added: [...after].filter((p) => !before.has(p)).length, removed: [...before].filter((p) => !after.has(p)).length, reason: body.reason },
      });
      out.phrase_version_id = phraseVersionId(version);
    }
    return { status: 200, body: out };
  });
}
