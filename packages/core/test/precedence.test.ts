import { describe, expect, it } from 'vitest';
import {
  APPROVAL_DECISION_PRECEDENCE,
  explain,
  EXECUTION_PRECEDENCE,
  INTAKE_PRECEDENCE,
  LIFECYCLE_CODES,
  RELEASE_RECHECK_DENIAL_CODES,
  REASON_CODES,
  selectPrimary,
} from '../src';
import { criterion, identifiers, requirementsText } from './spec-text';

const known = new Set<string>(REASON_CODES);
const codesIn = (s: string) => identifiers(s).filter((i) => known.has(i));

describe('reason codes and precedence tables match requirements.md', () => {
  it('REASON_CODES equals the glossary list', () => {
    const glossary = requirementsText()
      .split('- **Reason Code:**')[1]!
      .split('\n')[0]!;
    const fromSpec = [...new Set(identifiers(glossary).filter((i) => !i.startsWith('R33')))];
    expect([...REASON_CODES].sort()).toEqual([...fromSpec].sort());
  });

  it('R33.1 intake precedence', () => {
    expect(INTAKE_PRECEDENCE.filter((e) => e !== 'MATCHING_RETRY_RESOLUTION')).toEqual(codesIn(criterion(33, 1)));
  });
  it('R33.2 approval decision precedence', () => {
    expect([...APPROVAL_DECISION_PRECEDENCE]).toEqual(codesIn(criterion(33, 2)));
  });
  it('R33.3 execution precedence', () => {
    expect([...EXECUTION_PRECEDENCE]).toEqual(codesIn(criterion(33, 3)));
  });
  it('R33.4 release recheck range is AGENT_NOT_ACTIVE through TOOL_ACCESS_NOT_APPROVED', () => {
    expect(RELEASE_RECHECK_DENIAL_CODES[0]).toBe('AGENT_NOT_ACTIVE');
    expect(RELEASE_RECHECK_DENIAL_CODES.at(-1)).toBe('TOOL_ACCESS_NOT_APPROVED');
    expect(RELEASE_RECHECK_DENIAL_CODES).not.toContain('POLICY_APPLICABILITY_UNKNOWN');
    expect(criterion(33, 4)).toContain('AGENT_NOT_ACTIVE through TOOL_ACCESS_NOT_APPROVED');
  });
  it('lifecycle codes are the four named in R11.12', () => {
    expect([...LIFECYCLE_CODES].sort()).toEqual(
      ['ACTION_CATEGORY_SUSPENDED', 'AGENT_NOT_ACTIVE', 'AGENT_NOT_REGISTERED', 'USE_CASE_NOT_ACTIVE'].sort(),
    );
    expect(codesIn(criterion(11, 12)).sort()).toEqual([...LIFECYCLE_CODES].sort());
  });
  it('hard denials rank above the approval requirement (R33.5)', () => {
    expect(selectPrimary(['HUMAN_APPROVAL_REQUIRED', 'DATASET_ACCESS_NOT_APPROVED'], INTAKE_PRECEDENCE)).toBe(
      'DATASET_ACCESS_NOT_APPROVED',
    );
  });
  it('selectPrimary returns null for no codes', () => {
    expect(selectPrimary([], INTAKE_PRECEDENCE)).toBeNull();
  });
  it('INTEGRATION_RETIRED is a stored closure reason only: no precedence table can select it, and it is not one of the four generic lifecycle codes of R11.12', () => {
    expect(REASON_CODES).toContain('INTEGRATION_RETIRED');
    for (const table of [INTAKE_PRECEDENCE, APPROVAL_DECISION_PRECEDENCE, EXECUTION_PRECEDENCE]) expect(table as readonly string[]).not.toContain('INTEGRATION_RETIRED');
    expect(LIFECYCLE_CODES.has('INTEGRATION_RETIRED')).toBe(false);
    expect(LIFECYCLE_CODES.has('AGENT_NOT_REGISTERED')).toBe(true); // unchanged: not broadened
    expect(explain('INTEGRATION_RETIRED', {}, 'authorized')).toMatch(/retired/);
  });
});
