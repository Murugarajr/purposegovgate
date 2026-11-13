import { describe, expect, it } from 'vitest';
import { ActionRequestBodySchema, explain, fieldErrors, LIFECYCLE_CODES, REASON_CODES } from '../src';

const valid = {
  agent_version: '1.0.0',
  action_type: 'DATA_ACCESS',
  resource_type: 'DATASET',
  resource_id: '00000000-0000-4000-8000-0000000000f1',
  resource_version: '1.0',
  operation: 'READ',
  requested_fields: ['ticket_id'],
  declared_purpose: 'p',
  environment: 'DEV',
  idempotency_key: 'abcdefghijklmnop1234',
  environment_generation: '00000000-0000-4000-8000-000000000001',
  correlation_id: '00000000-0000-4000-8000-000000000002',
  request_timestamp: '2026-11-13T12:00:00.000Z',
};

describe('ActionRequestBodySchema', () => {
  it('accepts a complete request and applies defaults', () => {
    const r = ActionRequestBodySchema.safeParse(valid);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.params).toEqual({});
  });
  it('rejects unknown fields (R10.3)', () => {
    expect(ActionRequestBodySchema.safeParse({ ...valid, role: 'admin' }).success).toBe(false);
  });
  it.each(['agent_version', 'resource_id', 'idempotency_key', 'environment_generation', 'declared_purpose'])(
    'rejects a missing %s',
    (k) => {
      const { [k]: _omit, ...rest } = valid as Record<string, unknown>;
      expect(ActionRequestBodySchema.safeParse(rest).success).toBe(false);
    },
  );
  it('rejects a short idempotency key and mismatched action/resource types', () => {
    expect(ActionRequestBodySchema.safeParse({ ...valid, idempotency_key: 'short' }).success).toBe(false);
    expect(ActionRequestBodySchema.safeParse({ ...valid, resource_type: 'TOOL' }).success).toBe(false);
  });
  it('requires at least one field for DATA_ACCESS', () => {
    expect(ActionRequestBodySchema.safeParse({ ...valid, requested_fields: [] }).success).toBe(false);
  });
  it('field errors never echo submitted values', () => {
    const r = ActionRequestBodySchema.safeParse({ ...valid, declared_purpose: '', idempotency_key: 'SECRET-VALUE!' });
    expect(r.success).toBe(false);
    if (!r.success) expect(JSON.stringify(fieldErrors(r.error))).not.toContain('SECRET-VALUE');
  });
});

describe('explanation templates (R11.12, R11.14)', () => {
  it('lifecycle codes are generic for agents and contain no status values or timestamps', () => {
    for (const code of LIFECYCLE_CODES) {
      const text = explain(code, { agentName: 'SupportRefundAgent v1.0' }, 'agent');
      expect(text).toBe('This request is not permitted at this time.');
      expect(text).not.toMatch(/SUSPENDED|RETIRED|DRAFT|\d{4}-\d{2}-\d{2}/);
    }
  });
  it('is deterministic and defined for every reason code', () => {
    for (const code of REASON_CODES) {
      expect(explain(code, { resourceName: 'x' }, 'authorized')).toBe(explain(code, { resourceName: 'x' }, 'authorized'));
      expect(explain(code).length).toBeGreaterThan(5);
    }
  });
  it('DENY text names the resource and the scope (R11.10, R23.7)', () => {
    expect(explain('DATASET_ACCESS_NOT_APPROVED', { resourceName: 'hr_records_demo' })).toContain(
      "outside the agent's approved purpose and data scope",
    );
  });
  it('ALLOW is worded as allowed under configured policy (R25.1)', () => {
    expect(explain(null)).toBe('Allowed under configured policy.');
  });
});
