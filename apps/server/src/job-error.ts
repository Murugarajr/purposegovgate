/**
 * Log fields for a failed background job (heartbeat, expiry sweep, dispatch sweep, monitor scan). Diagnostic only: it changes no behaviour, retry or schedule.
 *
 * `err` keeps the error's class name, as before. `errMessage` and `errCode` are added where available, so a failure can be told apart (a pool checkout timeout,
 * a connection ended by the server, a SQL error). The message is reduced before it is logged, because a database or connection message is not guaranteed to be
 * free of sensitive text: URLs (which can carry credentials), key=value secrets, quoted segments (where PostgreSQL puts input values and identifiers) and long
 * token-like strings are removed, and the result is capped. The code is logged only when it is a short alphanumeric code (a SQLSTATE such as 25P03, or a Node
 * code such as ECONNREFUSED). A thrown value that is not an Error is logged by its type only, never by its value. Nothing else is read from the error: no
 * detail, hint, query, parameters, cause objects or client. Building the fields never throws.
 */
const MAX_MESSAGE = 200;
const CODE = /^[A-Za-z0-9_-]{1,32}$/;
const NAME = /^[A-Za-z0-9_$.]{1,64}$/;
export interface JobErrorFields {
  err: string;
  errMessage?: string;
  errCode?: string;
  errType?: string;
}
export function sanitizeErrorMessage(message: string): string {
  return message
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[url]')
    .replace(/\b(password|passwd|pwd|secret|token|api[_-]?key|key|authorization|cookie)\b\s*[=:]\s*\S+/gi, '$1=[redacted]')
    .replace(/"[^"]*"/g, '"…"')
    .replace(/'[^']*'/g, "'…'")
    .replace(/[A-Za-z0-9+/_-]{24,}={0,2}/g, '[long-value]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MESSAGE);
}
export function jobErrorFields(err: unknown): JobErrorFields {
  try {
    if (err instanceof Error) {
      const out: JobErrorFields = { err: typeof err.name === 'string' && NAME.test(err.name) ? err.name : 'Error' };
      if (typeof err.message === 'string' && err.message.length > 0) out.errMessage = sanitizeErrorMessage(err.message);
      const code: unknown = (err as { code?: unknown }).code;
      if ((typeof code === 'string' || typeof code === 'number') && CODE.test(String(code))) out.errCode = String(code);
      return out;
    }
    return { err: 'NonError', errType: err === null ? 'null' : typeof err };
  } catch {
    return { err: 'UnloggableError' };
  }
}
