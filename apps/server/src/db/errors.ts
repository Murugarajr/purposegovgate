export type DbFailureKind =
  | 'LOCK_TIMEOUT'
  | 'DEADLOCK'
  | 'SERIALIZATION'
  | 'STATEMENT_TIMEOUT'
  | 'CONNECTION_LOST'
  | 'POOL_TIMEOUT'
  | 'AUDIT_IMMUTABLE'
  | 'PROTOCOL_GUARD'
  | 'TRANSITION_GUARD'
  | 'PERMISSION_DENIED'
  | 'DETERMINISTIC'
  | 'UNKNOWN';

export interface DbFailure {
  kind: DbFailureKind;
  /** A confirmed transient rollback: nothing changed and the caller may retry explicitly (R31.9). */
  transient: boolean;
}

const CONNECTION_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND']);

/** Maps node-pg errors to the classes of design 3.2.6. */
export function classifyDbError(err: unknown): DbFailure {
  const e = err as { code?: string; message?: string } | null;
  const code = e?.code ?? '';
  const message = e?.message ?? '';
  switch (code) {
    case '55P03':
      return { kind: 'LOCK_TIMEOUT', transient: true };
    case '40P01':
      return { kind: 'DEADLOCK', transient: true };
    case '40001':
      return { kind: 'SERIALIZATION', transient: true };
    case '57014':
      return { kind: 'STATEMENT_TIMEOUT', transient: true };
    case 'PGG01':
      return { kind: 'AUDIT_IMMUTABLE', transient: false };
    case 'PGG02':
      return { kind: 'PROTOCOL_GUARD', transient: false };
    case 'PGG03':
      return { kind: 'TRANSITION_GUARD', transient: false };
    case '42501':
      return { kind: 'PERMISSION_DENIED', transient: false };
  }
  if (CONNECTION_CODES.has(code) || code.startsWith('08') || code === '57P01' || code === '57P02' || code === '57P03') {
    return { kind: 'CONNECTION_LOST', transient: true };
  }
  if (/timeout exceeded when trying to connect/i.test(message)) return { kind: 'POOL_TIMEOUT', transient: true };
  if (/connection terminated|connection error|client has encountered a connection error/i.test(message)) {
    return { kind: 'CONNECTION_LOST', transient: true };
  }
  if (/^(22|23|42)/.test(code)) return { kind: 'DETERMINISTIC', transient: false };
  return { kind: 'UNKNOWN', transient: false };
}

/** Thrown when a local operation fails in a way that will fail again: the request ends in FAILED (R31.5). */
export class DeterministicOperationError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'DeterministicOperationError';
  }
}

/** Thrown for behavior that belongs to a later slice. The enclosing transaction rolls back, so the request fails closed. */
export class NotImplementedInSliceError extends Error {
  constructor(readonly feature: string) {
    super(`${feature} is not implemented in this slice`);
    this.name = 'NotImplementedInSliceError';
  }
}
/** A registered Tool and operation that the server has no handler for. Thrown before any reservation, so nothing is stored (D1). */
export class UnsupportedOperationError extends Error {
  constructor(readonly tool: string | null, readonly operation: string) {
    super('unsupported tool and operation combination');
    this.name = 'UnsupportedOperationError';
  }
}
/** Operation parameters that are not a valid payload for the Tool's handler (D2). Field names and short messages only, never submitted values. */
export class InvalidOperationParamsError extends Error {
  constructor(readonly problems: { field: string; message: string }[]) {
    super('invalid operation parameters');
    this.name = 'InvalidOperationParamsError';
  }
}
