import { describe, expect, it } from 'vitest';
import { ADMISSION_OPERATIONS, ALLOWED_IN_MAINTENANCE, REFUSED_IN_MAINTENANCE, admission } from '../src/admission';
// The admission table (S6 amendment 5): what Reset Maintenance Mode allows and refuses, in one place.
describe('admission', () => {
  it('admits every operation in NORMAL mode', () => {
    for (const op of ADMISSION_OPERATIONS) expect(admission('NORMAL', op), op).toEqual({ admitted: true, code: null });
  });
  it('in MAINTENANCE refuses exactly the listed operations with ENVIRONMENT_RESET_IN_PROGRESS (R29.10)', () => {
    expect([...REFUSED_IN_MAINTENANCE].sort()).toEqual(
      ['ALERT_STATUS_CHANGE', 'APPROVAL_DECISION', 'EVIDENCE_EXPORT', 'EXECUTION_COMMIT', 'EXECUTION_START', 'EXPIRY_SWEEP', 'GOVERNANCE_MUTATION', 'INTAKE', 'MONITOR_SCAN', 'OPERATOR_CREDENTIAL_CHANGE', 'OUTPUT_RELEASE', 'REQUESTER_SESSION_ISSUE'].sort(),
    );
    for (const op of REFUSED_IN_MAINTENANCE) expect(admission('MAINTENANCE', op), op).toEqual({ admitted: false, code: 'ENVIRONMENT_RESET_IN_PROGRESS' });
  });
  it('in MAINTENANCE allows only the narrowly defined operational operations (R29.22 and the S6 decisions)', () => {
    expect([...ALLOWED_IN_MAINTENANCE].sort()).toEqual(
      ['AUDIT_APPEND', 'DISPATCH_SWEEP', 'HEARTBEAT_WRITE', 'HOSTED_RESULT_RECORD', 'LOGIN', 'OPERATOR_MAINTENANCE_COMMAND', 'READ_API_TOKEN_USE', 'VIEW_READ'].sort(),
    );
    for (const op of ALLOWED_IN_MAINTENANCE) expect(admission('MAINTENANCE', op), op).toEqual({ admitted: true, code: null });
  });
  it('classifies every operation exactly once', () => {
    expect(new Set([...REFUSED_IN_MAINTENANCE, ...ALLOWED_IN_MAINTENANCE]).size).toBe(ADMISSION_OPERATIONS.length);
    expect(REFUSED_IN_MAINTENANCE.length + ALLOWED_IN_MAINTENANCE.length).toBe(ADMISSION_OPERATIONS.length);
  });
});
