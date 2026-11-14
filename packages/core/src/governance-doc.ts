import { z } from 'zod';
import { stableStringify } from './applicability';
import { SeedConfigSchema, type SeedConfig } from './seed-schema';

/**
 * The governance document accepted by `config/apply` and stored in `config_versions.document` (design 4.5.1).
 * It is the governance part of the seed document only. By construction it has NO accounts, passwords, integrations (which carry
 * a credential identity), fixtures, labels, environment generation or any other runtime or system state, and the schema is strict,
 * so an unsupported field is rejected rather than ignored.
 */
const S = SeedConfigSchema.shape;
const ownerId = z.uuid().nullable();
/** A use case may have an unassigned owner only while it is not ACTIVE (R6.2, R6.8). The owners endpoint is how such a state arises. */
const UseCaseGov = z
  .strictObject({ ...S.use_cases.element.shape, owners: z.strictObject({ business: ownerId, data: ownerId, security: ownerId, legal: ownerId }) })
  .superRefine((u, ctx) => {
    const missing = (Object.entries(u.owners) as [string, string | null][]).filter(([, v]) => v === null).map(([k]) => k);
    if (u.status === 'ACTIVE' && missing.length) ctx.addIssue({ code: 'custom', path: ['owners'], message: `an ACTIVE use case needs every owner (unassigned: ${missing.join(', ')})` });
  });
export const GovernanceDocSchema = z
  .strictObject({
    schema_version: z.literal(1),
    policy_version: S.policy_version,
    vendors: S.vendors,
    models: S.models,
    use_cases: z.array(UseCaseGov),
    agents: S.agents,
    datasets: S.datasets,
    tools: S.tools,
    permissions: S.permissions,
    policy_rules: S.policy_rules,
  })
  .superRefine((d, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const unique = (name: string, ids: string[]) => {
      const seen = new Set<string>();
      ids.forEach((v, i) => {
        if (seen.has(v)) issue([name, i], `duplicate ${name} identifier`);
        seen.add(v);
      });
    };
    unique('vendors', d.vendors.map((x) => x.id));
    unique('models', d.models.map((x) => x.id));
    unique('use_cases', d.use_cases.map((x) => x.id));
    unique('agents', d.agents.map((x) => x.id));
    unique('datasets', d.datasets.map((x) => x.id));
    unique('tools', d.tools.map((x) => x.id));
    unique('permissions', d.permissions.map((x) => x.id));
    unique('policy_rules', d.policy_rules.map((x) => x.rule_id));
    unique('use_cases.name', d.use_cases.map((x) => x.name));
    const vendors = new Set(d.vendors.map((x) => x.id));
    const useCases = new Set(d.use_cases.map((x) => x.id));
    const agents = new Set(d.agents.map((x) => x.id));
    const resources = new Set([...d.datasets.map((x) => x.id), ...d.tools.map((x) => x.id)]);
    d.models.forEach((m, i) => {
      if (!vendors.has(m.vendor_id)) issue(['models', i, 'vendor_id'], 'unknown vendor');
      m.use_case_ids.forEach((u, j) => useCases.has(u) || issue(['models', i, 'use_case_ids', j], 'unknown use case'));
    });
    d.tools.forEach((t, i) => {
      if (!vendors.has(t.provider_vendor_id)) issue(['tools', i, 'provider_vendor_id'], 'unknown vendor');
      t.use_case_ids.forEach((u, j) => useCases.has(u) || issue(['tools', i, 'use_case_ids', j], 'unknown use case'));
    });
    d.datasets.forEach((x, i) => x.use_case_ids.forEach((u, j) => useCases.has(u) || issue(['datasets', i, 'use_case_ids', j], 'unknown use case')));
    d.agents.forEach((a, i) => useCases.has(a.use_case_id) || issue(['agents', i, 'use_case_id'], 'unknown use case'));
    d.permissions.forEach((p, i) => {
      if (!agents.has(p.agent_id)) issue(['permissions', i, 'agent_id'], 'unknown agent');
      if (!resources.has(p.resource_id)) issue(['permissions', i, 'resource_id'], 'unknown resource');
      if (!(new Date(p.valid_until).getTime() > new Date(p.valid_from).getTime())) issue(['permissions', i, 'valid_until'], 'must be later than valid_from');
    });
  });
export type GovernanceDoc = z.infer<typeof GovernanceDocSchema>;

/** The governance part of a seed document. Used for configuration version 1 of a freshly seeded environment. */
export function governanceDocFromSeed(cfg: SeedConfig): GovernanceDoc {
  return canonicalizeGovernanceDoc({
    schema_version: 1,
    policy_version: cfg.policy_version,
    vendors: cfg.vendors,
    models: cfg.models,
    use_cases: cfg.use_cases,
    agents: cfg.agents,
    datasets: cfg.datasets,
    tools: cfg.tools,
    permissions: cfg.permissions,
    policy_rules: cfg.policy_rules,
  });
}

const byKey = <T>(rows: T[], key: (r: T) => string): T[] => [...rows].sort((a, b) => key(a).localeCompare(key(b)));
/** Deterministic order and normalized timestamps and id lists, so equal governance state always yields the same document and hash. */
export function canonicalizeGovernanceDoc(d: GovernanceDoc): GovernanceDoc {
  const ids = (xs: string[]) => [...xs].sort();
  return {
    schema_version: 1,
    policy_version: d.policy_version,
    vendors: byKey(d.vendors, (x) => x.id),
    models: byKey(d.models, (x) => x.id).map((m) => ({ ...m, use_case_ids: ids(m.use_case_ids) })),
    use_cases: byKey(d.use_cases, (x) => x.id),
    agents: byKey(d.agents, (x) => x.id),
    datasets: byKey(d.datasets, (x) => x.id).map((x) => ({ ...x, use_case_ids: ids(x.use_case_ids) })),
    tools: byKey(d.tools, (x) => x.id).map((x) => ({ ...x, use_case_ids: ids(x.use_case_ids) })),
    permissions: byKey(d.permissions, (x) => x.id).map((p) => ({
      ...p, valid_from: new Date(p.valid_from).toISOString(), valid_until: new Date(p.valid_until).toISOString(),
    })),
    policy_rules: byKey(d.policy_rules, (x) => x.rule_id),
  };
}
export const governanceDocText = (d: GovernanceDoc): string => stableStringify(canonicalizeGovernanceDoc(d));

/** Section keys, entity key, and whether an omitted entity may be deleted. Everything else must be retired instead. */
export const ENTITY_SECTIONS = [
  { section: 'vendors', key: 'id', deletable: false },
  { section: 'models', key: 'id', deletable: false },
  { section: 'use_cases', key: 'id', deletable: false },
  { section: 'agents', key: 'id', deletable: false },
  { section: 'datasets', key: 'id', deletable: false },
  { section: 'tools', key: 'id', deletable: false },
  { section: 'permissions', key: 'id', deletable: false },
  { section: 'policy_rules', key: 'rule_id', deletable: true },
] as const;
export type EntitySection = (typeof ENTITY_SECTIONS)[number]['section'];

/** Strings that must never appear in a stored governance document. A defence in depth beside the strict schema. */
export function findForbiddenInDocument(doc: unknown): string[] {
  const hits: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`));
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (/pass(word)?|secret|token|key_hash|api[_-]?key|cookie|csrf|authorization|session|generation|origin|header/i.test(k)) hits.push(`${path}.${k}`);
        walk(x, `${path}.${k}`);
      }
    }
  };
  walk(doc, '$');
  return hits;
}
