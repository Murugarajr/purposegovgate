import { readFileSync } from 'node:fs';
import { SeedConfigSchema, governanceDocFromSeed, uuidv7, type SeedConfig } from '@pgg/core';
import { insertAudit } from './audit/audit';
import { DIGEST_KEY_ID } from './config/env';
import type { Db } from './db/pool';
import { withGovernanceTx } from './db/tx';
import { hashPassword } from './security/passwords';
import { sha256Hex } from './security/hash';

export interface SeedInput {
  /** Raw text of the seed file; its SHA-256 is recorded as the applied configuration version. */
  documentText: string;
  /** Plaintext demo passwords by username. They are hashed before any transaction opens and never stored or logged. */
  passwords: Record<string, string>;
  integrationKey: string;
  operatorId: string;
  /** Set only by `reset teardown`: the new environment's FIRST audit event records the reset (S6 amendment 10). */
  reset?: ResetCompletion;
}

export interface ResetCompletion {
  previousGeneration: string;
  /** Whether an export was taken or explicitly skipped. */
  exportState: 'EXPORTED' | 'EXPORT_SKIPPED';
  exportSha256?: string;
  exportBytes?: number;
  /** The phases the reset went through in the old database (action and UTC time). The old database no longer exists. */
  phaseHistory: { action: string; at: string }[];
}

export class SeedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeedError';
  }
}

export const passwordVarName = (username: string): string => `SEED_PASSWORD_${username.toUpperCase().replace(/-/g, '_')}`;

/**
 * Everything `seedEnvironment` needs from the host environment, checked WITHOUT touching any database. `reset teardown` calls it before it drops anything, so a missing password or key stops the
 * reset while the old environment still exists.
 */
export function prepareSeedInput(file: string, env: NodeJS.ProcessEnv, operatorId: string): Omit<SeedInput, 'reset'> {
  const documentText = readFileSync(file, 'utf8');
  const cfg = parseSeed(documentText);
  const passwords: Record<string, string> = {};
  for (const a of cfg.accounts) {
    const v = env[passwordVarName(a.username)];
    if (v) passwords[a.username] = v;
    if (!v || v.length < 12) throw new SeedError(`${passwordVarName(a.username)} is missing or shorter than 12 characters (password for ${a.username})`);
  }
  const integrationKey = env.INTEGRATION_KEY ?? '';
  if (integrationKey.length < 32) throw new SeedError('INTEGRATION_KEY must be at least 32 characters');
  if (!operatorId) throw new SeedError('an operator identity is required (PGG_OPERATOR_ID)');
  return { documentText, passwords, integrationKey, operatorId };
}

export function parseSeed(documentText: string): SeedConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(documentText);
  } catch {
    throw new SeedError('seed file is not valid JSON');
  }
  const parsed = SeedConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new SeedError(`seed file failed validation at ${first?.path.join('.') ?? '(root)'}: ${first?.message ?? 'invalid'}`);
  }
  return parsed.data;
}

/**
 * Loads the governance configuration and synthetic fixtures into an empty environment. Runs as the operator role,
 * under the exclusive governance lock, in one transaction (all or nothing). Refuses to re-seed.
 */
export async function seedEnvironment(operatorDb: Db, input: SeedInput): Promise<{ generation: string }> {
  if (!input.operatorId) throw new SeedError('an operator identity is required (PGG_OPERATOR_ID)');
  if (input.integrationKey.length < 32) throw new SeedError('INTEGRATION_KEY must be at least 32 characters');
  const cfg = parseSeed(input.documentText);

  // Hash first: no transaction (and no lock) is held while argon2 runs.
  const hashes = new Map<string, string>();
  for (const a of cfg.accounts) {
    const pw = input.passwords[a.username];
    if (!pw || pw.length < 12) {
      throw new SeedError(`${passwordVarName(a.username)} is missing or shorter than 12 characters (password for ${a.username})`);
    }
    hashes.set(a.username, await hashPassword(pw));
  }

  const generation = uuidv7();
  await withGovernanceTx(operatorDb, async (trx) => {
    const existing = await trx.selectFrom('system_state').select('environment_generation').executeTakeFirst();
    if (existing) throw new SeedError('environment is already seeded; reset the development database to seed again');

    await trx.insertInto('accounts').values(
      cfg.accounts.map((a) => ({
        id: a.id,
        username: a.username,
        display_name: a.display_name,
        password_hash: hashes.get(a.username)!,
        roles: a.roles,
      })),
    ).execute();
    await trx.insertInto('vendors').values(
      cfg.vendors.map((v) => ({ id: v.id, name: v.name, description: v.description, owner_account_id: v.owner, status: v.status })),
    ).execute();
    await trx.insertInto('models').values(
      cfg.models.map((m) => ({
        id: m.id, name: m.name, version: m.version, vendor_id: m.vendor_id, owner_account_id: m.owner,
        description: m.description, status: m.status,
      })),
    ).execute();
    await trx.insertInto('use_cases').values(
      cfg.use_cases.map((u) => ({
        id: u.id, name: u.name, description: u.description, intended_purpose: u.intended_purpose,
        risk_tier: u.risk_tier, deployment_environment: u.deployment_environment, status: u.status, version: u.version,
      })),
    ).execute();
    const ownerRows = cfg.use_cases.flatMap((u) => [
      { use_case_id: u.id, role: 'BUSINESS_OWNER', account_id: u.owners.business },
      { use_case_id: u.id, role: 'DATA_OWNER', account_id: u.owners.data },
      { use_case_id: u.id, role: 'SECURITY_OWNER', account_id: u.owners.security },
      { use_case_id: u.id, role: 'LEGAL_OWNER', account_id: u.owners.legal },
    ]);
    await trx.insertInto('use_case_owners').values(ownerRows).execute();
    await trx.insertInto('agents').values(
      cfg.agents.map((a) => ({
        id: a.id, name: a.name, version: a.version, description: a.description, environment: a.environment,
        approved_purpose: a.approved_purpose, use_case_id: a.use_case_id, owner_account_id: a.owner, status: a.status,
      })),
    ).execute();
    await trx.insertInto('integrations').values(
      cfg.integrations.map((i) => ({
        id: i.id, name: i.name, description: i.description, agent_id: i.agent_id, vendor_id: i.vendor_id, version: i.version, owner_account_id: i.owner,
        key_hash: sha256Hex(input.integrationKey), status: i.status,
      })),
    ).execute();
    await trx.insertInto('datasets').values(
      cfg.datasets.map((d) => ({
        id: d.id, name: d.name, version: d.version, owner_account_id: d.owner, classification: d.classification,
        description: d.description, source_system: d.source_system,
        approved_purposes: JSON.stringify(d.approved_purposes), status: d.status, fields: JSON.stringify(d.fields),
      })),
    ).execute();
    await trx.insertInto('tools').values(
      cfg.tools.map((t) => ({
        id: t.id, name: t.name, provider_vendor_id: t.provider_vendor_id, operation: t.operation, risk_level: t.risk_level,
        owner_account_id: t.owner, description: t.description, version: t.version, status: t.status,
      })),
    ).execute();

    const assets = [
      ...cfg.models.flatMap((m) => m.use_case_ids.map((u) => ({ use_case_id: u, asset_type: 'MODEL', asset_id: m.id }))),
      ...cfg.integrations.flatMap((i) => i.use_case_ids.map((u) => ({ use_case_id: u, asset_type: 'INTEGRATION', asset_id: i.id }))),
      ...cfg.datasets.flatMap((d) => d.use_case_ids.map((u) => ({ use_case_id: u, asset_type: 'DATASET', asset_id: d.id }))),
      ...cfg.tools.flatMap((t) => t.use_case_ids.map((u) => ({ use_case_id: u, asset_type: 'TOOL', asset_id: t.id }))),
    ];
    if (assets.length) await trx.insertInto('use_case_assets').values(assets).execute();

    if (cfg.permissions.length) {
      await trx.insertInto('permissions').values(
        cfg.permissions.map((p) => ({
          id: p.id, agent_id: p.agent_id, resource_type: p.resource_type, resource_id: p.resource_id,
          resource_versions: p.resource_versions, purpose: p.purpose, operation: p.operation, environment: p.environment,
          allowed_fields: p.allowed_fields, valid_from: p.valid_from, valid_until: p.valid_until,
          created_by: p.created_by, status: p.status,
        })),
      ).execute();
    }
    if (cfg.policy_rules.length) {
      await trx.insertInto('policy_rules').values(
        cfg.policy_rules.map((r) => ({
          rule_id: r.rule_id, revision: r.revision, scope_agent: r.scope.agent, scope_use_case: r.scope.use_case,
          scope_purpose: r.scope.purpose, scope_resource: r.scope.resource, scope_operation: r.scope.operation,
          scope_environment: r.scope.environment, enforcement: JSON.stringify(r.enforcement), documentation: r.documentation,
        })),
      ).execute();
    }
    await trx.insertInto('policy_versions').values({ version: cfg.policy_version, created_by: input.operatorId }).execute();
    await trx.insertInto('config_versions').values({
      version: 1, document_sha256: sha256Hex(input.documentText), applied_by: input.operatorId,
      // The governance part only: no accounts, passwords, integrations, fixtures or system state (design 4.5.1).
      document: JSON.stringify(governanceDocFromSeed(cfg)), document_absent_reason: null,
    }).execute();
    await trx.insertInto('system_state').values({
      environment_generation: generation, digest_key_id: DIGEST_KEY_ID, entered_by: input.operatorId,
    }).execute();

    // Synthetic fixtures. The operator can insert into hr_records_demo but never read it back.
    await trx.insertInto('support_tickets_demo').values(cfg.fixtures.support_tickets_demo).execute();
    await trx.insertInto('product_kb_demo').values(cfg.fixtures.product_kb_demo).execute();
    await trx.insertInto('hr_records_demo').values(cfg.fixtures.hr_records_demo).execute();

    // After a reset, the FIRST audit event of the new environment says so. The history of the old environment did not survive the teardown, and nothing here claims a continuous or tamper-proof chain.
    if (input.reset) {
      await insertAudit(trx, {
        actorId: input.operatorId,
        actorType: 'SYSTEM',
        action: 'ENVIRONMENT_RESET_COMPLETED',
        resourceType: 'ENVIRONMENT',
        resourceId: generation,
        policyVersion: cfg.policy_version,
        generation,
        payload: {
          new_generation: generation,
          previous_generation: input.reset.previousGeneration,
          operator_id: input.operatorId,
          completed_at_utc: new Date().toISOString(),
          export: input.reset.exportState === 'EXPORTED' ? 'taken' : 'skipped',
          export_sha256: input.reset.exportSha256 ?? null,
          export_bytes: input.reset.exportBytes ?? null,
          phase_history: input.reset.phaseHistory,
          digest_key_id: DIGEST_KEY_ID,
          note: 'The audit history of the previous generation did not survive the teardown. This is the first event of the new environment; no continuous or tamper-proof chain across the reset is claimed.',
        },
      });
    }
    await insertAudit(trx, {
      actorId: input.operatorId,
      actorType: 'SYSTEM',
      action: 'ENVIRONMENT_SEEDED',
      resourceType: 'ENVIRONMENT',
      resourceId: generation,
      policyVersion: cfg.policy_version,
      generation,
      payload: { config_version: 1, accounts: cfg.accounts.length, policy_rules: cfg.policy_rules.length },
    });
  });
  return { generation };
}
