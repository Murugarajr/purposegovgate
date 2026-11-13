import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SeedConfigSchema } from '../src';

const SEED = fileURLToPath(new URL('../../../config/governance.seed.json', import.meta.url));
const load = () => JSON.parse(readFileSync(SEED, 'utf8'));
const errorsFor = (cfg: unknown) => {
  const r = SeedConfigSchema.safeParse(cfg);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('seed.schema: config/governance.seed.json', () => {
  it('the committed seed validates', () => {
    expect(errorsFor(load())).toEqual([]);
  });
  it('is labeled synthetic and carries no secret-like values', () => {
    const text = readFileSync(SEED, 'utf8');
    expect(JSON.parse(text).label).toMatch(/SYNTHETIC/);
    expect(text).not.toMatch(/password|secret|api[_-]?key|bearer|private key/i);
  });
  it('rejects a missing required field with a field-level error', () => {
    const c = load();
    delete c.use_cases[0].intended_purpose;
    expect(errorsFor(c).join('\n')).toMatch(/use_cases\.0\.intended_purpose/);
  });
  it('rejects an owner that is an agent principal or unknown id', () => {
    const c = load();
    c.use_cases[0].owners.security = c.agents[0].id;
    expect(errorsFor(c).join('\n')).toMatch(/use_cases\.0\.owners\.security: owner must be an individual human account/);
  });
  it('rejects an owner who does not hold the matching role', () => {
    const c = load();
    c.use_cases[0].owners.legal = c.accounts.find((a: any) => a.username === 'demo-admin').id;
    expect(errorsFor(c).join('\n')).toMatch(/Legal Owner role/);
  });
  it.each(['pay*', '*pay', 'a,b', 'a|b', '[a-z]', '{a,b}', 'a?'])('rejects partial wildcard or pattern scope %s', (v) => {
    const c = load();
    c.policy_rules[0].scope.resource = v;
    expect(errorsFor(c).join('\n')).toMatch(/policy_rules\.0\.scope\.resource/);
  });
  it('accepts the whole-field wildcard and exact identifiers', () => {
    const c = load();
    c.policy_rules[0].scope.resource = '*';
    c.policy_rules[0].scope.agent = '00000000-0000-4000-8000-0000000000d1';
    expect(errorsFor(c)).toEqual([]);
  });
  it('rejects unknown keys and a seed not labeled SYNTHETIC', () => {
    const c = load();
    c.surprise = true;
    expect(errorsFor(c).length).toBeGreaterThan(0);
    const d = load();
    d.label = 'production data';
    expect(errorsFor(d).join('\n')).toMatch(/SYNTHETIC/);
  });
  it('the HR dataset is not linked to the use case and the demo HR request needs no PROHIBITED field', () => {
    const c = load();
    const hr = c.datasets.find((d: any) => d.name === 'hr_records_demo');
    expect(hr.use_case_ids).toEqual([]);
    expect(hr.fields.filter((f: any) => f.classification === 'PROHIBITED').map((f: any) => f.name)).toEqual(['salary_band']);
  });
  it('refund amount, currency and target id are INTERNAL (R23.20)', () => {
    const c = load();
    const refunds = c.datasets.find((d: any) => d.name === 'refund_requests_demo');
    for (const n of ['amount_minor', 'currency', 'target_id']) {
      expect(refunds.fields.find((f: any) => f.name === n).classification).toBe('INTERNAL');
    }
  });
});
