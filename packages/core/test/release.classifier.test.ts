import { describe, expect, it } from 'vitest';
import { RELEASE_RECHECK_DENIAL_CODES, classifyRelease, classifyReleaseFailure, type Finding, type ReasonCode } from '../src';
// Task 18.2: the release-outcome classifier. Confirmed denial only from R33.4 Hard Authorization Denial findings (and the approved retirement
// condition), undetermined applicability as its own class, and every thrown failure as infrastructure.
const f = (code: ReasonCode): Finding => ({ findingId: `${code}#0`, checkId: code, code, detail: {} });
describe('classifyRelease', () => {
  it('passes when nothing is wrong, and findings outside the R33.4 range never deny', () => {
    expect(classifyRelease({ integrationRetired: false, findings: [], scopeReadable: true })).toEqual({ kind: 'PASS' });
    // HUMAN_APPROVAL_REQUIRED, APPROVAL_EXPIRED and the like are not Hard Authorization Denials at release (R33.4 applies only AGENT_NOT_ACTIVE..TOOL_ACCESS_NOT_APPROVED)
    for (const code of ['HUMAN_APPROVAL_REQUIRED', 'APPROVAL_EXPIRED', 'APPROVAL_INVALIDATED', 'POLICY_APPLICABILITY_UNKNOWN', 'AGENT_NOT_REGISTERED'] as ReasonCode[]) {
      expect(classifyRelease({ integrationRetired: false, findings: [f(code)], scopeReadable: true }).kind, code).toBe('PASS');
    }
  });
  it('every code in the R33.4 range is a confirmed denial, and the primary is the first in the execution order', () => {
    for (const code of RELEASE_RECHECK_DENIAL_CODES) {
      expect(classifyRelease({ integrationRetired: false, findings: [f(code)], scopeReadable: true })).toMatchObject({ kind: 'CONFIRMED_DENIAL', primary: code });
    }
    expect(classifyRelease({ integrationRetired: false, findings: [f('TOOL_ACCESS_NOT_APPROVED'), f('AGENT_NOT_ACTIVE')], scopeReadable: true })).toMatchObject({ primary: 'AGENT_NOT_ACTIVE' });
  });
  it('a retired originating integration is a confirmed denial INTEGRATION_RETIRED, first, with or without other findings, and independent of the agent', () => {
    expect(classifyRelease({ integrationRetired: true, findings: [], scopeReadable: true })).toMatchObject({ kind: 'CONFIRMED_DENIAL', primary: 'INTEGRATION_RETIRED' });
    expect(classifyRelease({ integrationRetired: true, findings: [f('AGENT_NOT_REGISTERED'), f('AGENT_NOT_ACTIVE')], scopeReadable: false })).toMatchObject({ primary: 'INTEGRATION_RETIRED' });
  });
  it('undetermined applicability is its own class, and a confirmed denial present at the same time takes precedence', () => {
    expect(classifyRelease({ integrationRetired: false, findings: [], scopeReadable: false })).toMatchObject({ kind: 'UNDETERMINED', finding: { code: 'POLICY_APPLICABILITY_UNKNOWN' } });
    expect(classifyRelease({ integrationRetired: false, findings: [f('PURPOSE_NOT_APPROVED')], scopeReadable: false })).toMatchObject({ kind: 'CONFIRMED_DENIAL', primary: 'PURPOSE_NOT_APPROVED' });
  });
  it('every thrown failure (lock timeout, deadlock, serialization, statement timeout, lost connection, policy-engine exception, audit-write failure) is infrastructure and never a denial', () => {
    for (const code of ['55P03', '40P01', '40001', '57014', 'ECONNRESET', undefined]) {
      expect(classifyReleaseFailure(Object.assign(new Error('x'), { code }))).toEqual({ kind: 'INFRASTRUCTURE' });
    }
    expect(classifyReleaseFailure(new Error('policy engine exploded'))).toEqual({ kind: 'INFRASTRUCTURE' });
  });
});
