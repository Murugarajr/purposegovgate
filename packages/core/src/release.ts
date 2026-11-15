import { EXECUTION_PRECEDENCE, RELEASE_RECHECK_DENIAL_CODES, selectPrimary } from './precedence';
import type { Finding } from './policy/types';
import type { ReasonCode } from './reason-codes';
/**
 * The release-outcome classifier (task 18.2). It has no new request state: it only chooses among the existing outcomes of design 3.7.
 *  - CONFIRMED_DENIAL: a Hard Authorization Denial is true against current state (R33.4: the originating Integration is RETIRED, checked first,
 *    or one of AGENT_NOT_ACTIVE through TOOL_ACCESS_NOT_APPROVED). It takes precedence over undetermined applicability.
 *  - UNDETERMINED: no denial is confirmed but Rule Applicability cannot be evaluated safely (the stored Rule Scope values are unreadable).
 *  - PASS: neither.
 * INFRASTRUCTURE is never produced from findings. Any thrown error (lock timeout, deadlock, serialization, statement timeout, lost connection,
 * a Policy Engine exception, an audit-write failure) is classified by `classifyReleaseFailure` as INFRASTRUCTURE, which never withholds permanently.
 */
export type ReleaseClass =
  | { kind: 'PASS' }
  | { kind: 'CONFIRMED_DENIAL'; primary: ReasonCode; findings: Finding[] }
  | { kind: 'UNDETERMINED'; finding: Finding }
  | { kind: 'INFRASTRUCTURE' };
export const INTEGRATION_RETIRED_FINDING: Finding = { findingId: 'INTEGRATION#0', checkId: 'INTEGRATION', code: 'INTEGRATION_RETIRED', detail: {} };
export function classifyRelease(input: { integrationRetired: boolean; findings: readonly Finding[]; scopeReadable: boolean }): ReleaseClass {
  const hard = input.findings.filter((f) => RELEASE_RECHECK_DENIAL_CODES.includes(f.code));
  if (input.integrationRetired) return { kind: 'CONFIRMED_DENIAL', primary: 'INTEGRATION_RETIRED', findings: [INTEGRATION_RETIRED_FINDING, ...hard] };
  if (hard.length) {
    return { kind: 'CONFIRMED_DENIAL', primary: selectPrimary(hard.map((f) => f.code), EXECUTION_PRECEDENCE) ?? hard[0]!.code, findings: hard };
  }
  if (!input.scopeReadable) {
    return { kind: 'UNDETERMINED', finding: { findingId: 'APPLICABILITY#0', checkId: 'APPLICABILITY', code: 'POLICY_APPLICABILITY_UNKNOWN', detail: { reason: 'stored rule scope values are unreadable' } } };
  }
  return { kind: 'PASS' };
}
/** Every failure that is not a classified finding is an infrastructure failure: the attempt rolls back and nothing is withheld (R32.19). */
export const classifyReleaseFailure = (_err: unknown): ReleaseClass => ({ kind: 'INFRASTRUCTURE' });
