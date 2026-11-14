import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GovernanceDocSchema, SeedConfigSchema, canonicalizeGovernanceDoc, findForbiddenInDocument, governanceDocFromSeed, governanceDocText } from '../src';

const seed = SeedConfigSchema.parse(JSON.parse(readFileSync(path.join(__dirname, '..', '..', '..', 'config', 'governance.seed.json'), 'utf8')));
const doc = () => structuredClone(governanceDocFromSeed(seed)) as Record<string, any>;

describe('governance document (design 4.5.1)', () => {
  it('the governance part of the seed validates, and contains no accounts, integrations, fixtures or system state', () => {
    const d = doc();
    expect(GovernanceDocSchema.safeParse(d).success).toBe(true);
    for (const k of ['accounts', 'integrations', 'fixtures', 'label', 'environment_generation', 'system_state']) expect(k in d).toBe(false);
  });
  it('is strict: an unsupported top-level or entity field is rejected, not ignored', () => {
    expect(GovernanceDocSchema.safeParse({ ...doc(), accounts: [] }).success).toBe(false);
    expect(GovernanceDocSchema.safeParse({ ...doc(), integrations: [] }).success).toBe(false);
    const d = doc();
    d.agents[0].password = 'x';
    expect(GovernanceDocSchema.safeParse(d).success).toBe(false);
  });
  it('rejects invalid references and partial wildcards, naming the field', () => {
    const d = doc();
    d.agents[0].use_case_id = '00000000-0000-4000-8000-00000000ffff';
    const r = GovernanceDocSchema.safeParse(d);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.some((i) => i.path.join('.') === 'agents.0.use_case_id')).toBe(true);
    const e = doc();
    e.policy_rules[0].scope.resource = 'tool-*';
    expect(GovernanceDocSchema.safeParse(e).success).toBe(false);
    const f = doc();
    f.permissions[0].valid_until = f.permissions[0].valid_from;
    expect(GovernanceDocSchema.safeParse(f).success).toBe(false);
  });
  it('rejects duplicate identifiers', () => {
    const d = doc();
    d.agents.push(structuredClone(d.agents[0]));
    expect(GovernanceDocSchema.safeParse(d).success).toBe(false);
  });
  it('canonical text is independent of input order and of key order', () => {
    const d = doc();
    const shuffled = { ...d, permissions: [...d.permissions].reverse(), vendors: [...d.vendors].reverse() } as any;
    expect(governanceDocText(shuffled)).toBe(governanceDocText(canonicalizeGovernanceDoc(d as any)));
  });
  it('the seed-derived document carries nothing secret or transport-related', () => {
    expect(findForbiddenInDocument(doc())).toEqual([]);
    expect(findForbiddenInDocument({ agents: [{ key_hash: 'x' }, { nested: { sessionId: 'y' } }] }).length).toBe(2);
  });
});
