import { z } from 'zod';
import { ENVIRONMENTS, OPERATIONS } from './schemas';

export const ROLES = [
  'Administrator',
  'Business Owner',
  'Data Owner',
  'Security Owner',
  'Legal Owner',
  'Reviewer',
  'Auditor',
] as const;
const CLASSIFICATIONS = ['PUBLIC', 'INTERNAL', 'SENSITIVE', 'RESTRICTED', 'PROHIBITED'] as const;
const LIFECYCLE = ['DRAFT', 'ACTIVE', 'SUSPENDED', 'RETIRED'] as const;
const REG_STATUS = ['ACTIVE', 'RETIRED'] as const;
const RISK = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

/** Exact identifier or the whole-field wildcard "*" only (R30.1, R30.2). */
const ScopeValue = z
  .string()
  .min(1)
  .max(200)
  .refine((v) => v === '*' || !/[*?[\]{}|,]/.test(v), 'partial wildcards, patterns, ranges and lists are not allowed');

const id = z.uuid();
const text = z.string().min(1).max(500);

const Field = z.strictObject({ name: z.string().min(1).max(64), classification: z.enum(CLASSIFICATIONS) });

export const SeedConfigSchema = z
  .strictObject({
    schema_version: z.literal(1),
    label: z.string().regex(/SYNTHETIC/, 'seed must be labeled SYNTHETIC'),
    policy_version: z.string().min(1),
    accounts: z.array(
      z.strictObject({
        id,
        username: z.string().regex(/^[a-z][a-z0-9-]{2,40}$/),
        display_name: text,
        roles: z.array(z.enum(ROLES)),
      }),
    ),
    vendors: z.array(z.strictObject({ id, name: text, description: text, owner: id, status: z.enum(REG_STATUS) })),
    models: z.array(
      z.strictObject({
        id,
        name: text,
        version: text,
        vendor_id: id,
        owner: id,
        description: text,
        status: z.enum(REG_STATUS),
        use_case_ids: z.array(id),
      }),
    ),
    use_cases: z.array(
      z.strictObject({
        id,
        name: text,
        description: text,
        intended_purpose: text,
        risk_tier: z.enum(RISK),
        deployment_environment: z.enum(ENVIRONMENTS),
        status: z.enum(LIFECYCLE),
        version: z.number().int().min(1),
        owners: z.strictObject({ business: id, data: id, security: id, legal: id }),
      }),
    ),
    agents: z.array(
      z.strictObject({
        id,
        name: text,
        version: text,
        description: text,
        environment: z.enum(ENVIRONMENTS),
        approved_purpose: text,
        use_case_id: id,
        owner: id,
        status: z.enum(LIFECYCLE),
      }),
    ),
    integrations: z.array(
      z.strictObject({
        id,
        name: text,
        description: text,
        agent_id: id,
        // EX-1: a seeded integration is registered with the same metadata R2.3 requires of an application registration (name, vendor, version, owner, description, status). A seed that omits one is rejected,
        // so the seed can no longer create a record whose version or owner was never recorded.
        vendor_id: id,
        version: text,
        owner: id,
        status: z.enum(REG_STATUS),
        use_case_ids: z.array(id),
      }),
    ),
    datasets: z.array(
      z.strictObject({
        id,
        name: text,
        version: text,
        owner: id,
        classification: z.enum(CLASSIFICATIONS),
        description: text,
        source_system: text,
        approved_purposes: z.array(text).min(1),
        status: z.enum(REG_STATUS),
        fields: z.array(Field).min(1),
        use_case_ids: z.array(id),
      }),
    ),
    tools: z.array(
      z.strictObject({
        id,
        name: text,
        provider_vendor_id: id,
        operation: z.enum(OPERATIONS),
        risk_level: z.enum(RISK),
        owner: id,
        description: text,
        version: text,
        status: z.enum(REG_STATUS),
        use_case_ids: z.array(id),
      }),
    ),
    permissions: z.array(
      z.strictObject({
        id,
        agent_id: id,
        resource_type: z.enum(['DATASET', 'TOOL']),
        resource_id: id,
        resource_versions: z.array(text).min(1),
        purpose: text,
        operation: z.enum(OPERATIONS),
        environment: z.enum(ENVIRONMENTS),
        allowed_fields: z.array(text).nullable(),
        valid_from: z.iso.datetime(),
        valid_until: z.iso.datetime(),
        created_by: id,
        status: z.enum(['ACTIVE', 'REVOKED', 'EXPIRED']),
      }),
    ),
    policy_rules: z.array(
      z.strictObject({
        rule_id: z.string().min(1).max(100),
        revision: z.number().int().min(1),
        scope: z.strictObject({
          agent: ScopeValue,
          use_case: ScopeValue,
          purpose: ScopeValue,
          resource: ScopeValue,
          operation: ScopeValue,
          environment: ScopeValue,
        }),
        enforcement: z.strictObject({
          effect: z.enum(['REQUIRE_APPROVAL', 'DENY']),
          approver_role: z.enum(['BUSINESS_OWNER', 'DATA_OWNER', 'SECURITY_OWNER', 'LEGAL_OWNER']).optional(),
        }),
        documentation: text,
      }),
    ),
    fixtures: z.strictObject({
      support_tickets_demo: z.array(
        z.strictObject({
          ticket_id: text,
          subject: text,
          status: text,
          summary: text,
          customer_email: text,
        }),
      ),
      product_kb_demo: z.array(z.strictObject({ article_id: text, title: text, body: text })),
      hr_records_demo: z.array(
        z.strictObject({ employee_id: text, department: text, salary_band: text, performance_notes: text }),
      ),
    }),
  })
  .superRefine((cfg, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const accounts = new Map(cfg.accounts.map((a) => [a.id, a]));
    const useCases = new Set(cfg.use_cases.map((u) => u.id));
    const agents = new Set(cfg.agents.map((a) => a.id));
    const roleFor = { business: 'Business Owner', data: 'Data Owner', security: 'Security Owner', legal: 'Legal Owner' } as const;

    const requireHuman = (path: (string | number)[], accountId: string) => {
      if (!accounts.has(accountId)) issue(path, 'owner must be an individual human account (agents and unknown ids are rejected)');
    };
    cfg.use_cases.forEach((u, i) => {
      for (const [k, role] of Object.entries(roleFor) as [keyof typeof roleFor, string][]) {
        const ownerId = u.owners[k];
        requireHuman(['use_cases', i, 'owners', k], ownerId);
        const acct = accounts.get(ownerId);
        if (acct && !acct.roles.includes(role as (typeof ROLES)[number])) {
          issue(['use_cases', i, 'owners', k], `owner account must hold the ${role} role`);
        }
      }
    });
    cfg.agents.forEach((a, i) => {
      if (!useCases.has(a.use_case_id)) issue(['agents', i, 'use_case_id'], 'unknown use case');
      requireHuman(['agents', i, 'owner'], a.owner);
    });
    const vendors = new Set(cfg.vendors.map((v) => v.id));
    cfg.integrations.forEach((x, i) => {
      if (!agents.has(x.agent_id)) issue(['integrations', i, 'agent_id'], 'unknown agent');
      if (!vendors.has(x.vendor_id)) issue(['integrations', i, 'vendor_id'], 'unknown vendor');
      requireHuman(['integrations', i, 'owner'], x.owner);
    });
    cfg.datasets.forEach((d, i) => requireHuman(['datasets', i, 'owner'], d.owner));
    cfg.tools.forEach((t, i) => requireHuman(['tools', i, 'owner'], t.owner));
    cfg.vendors.forEach((v, i) => requireHuman(['vendors', i, 'owner'], v.owner));
    cfg.models.forEach((m, i) => requireHuman(['models', i, 'owner'], m.owner));
    const resources = new Set([...cfg.datasets.map((d) => d.id), ...cfg.tools.map((t) => t.id)]);
    cfg.permissions.forEach((p, i) => {
      if (!agents.has(p.agent_id)) issue(['permissions', i, 'agent_id'], 'unknown agent');
      if (!resources.has(p.resource_id)) issue(['permissions', i, 'resource_id'], 'unknown resource');
      requireHuman(['permissions', i, 'created_by'], p.created_by);
    });
    const usernames = new Set<string>();
    cfg.accounts.forEach((a, i) => {
      if (usernames.has(a.username)) issue(['accounts', i, 'username'], 'duplicate username');
      usernames.add(a.username);
    });
  });

export type SeedConfig = z.infer<typeof SeedConfigSchema>;
