import pino, { type LoggerOptions } from 'pino';

/**
 * Operational logger configuration (task 1.3, R17.1, R17.5). Operational logs are not the audit ledger (R15.11).
 * Credentials are redacted by path, request logs never include headers, bodies, query strings or client addresses.
 */
export const LOG_REDACT_PATHS = [
  'authorization',
  'cookie',
  'set-cookie',
  'x-pgg-requester-session',
  'x-csrf-token',
  'headers.authorization',
  'headers.cookie',
  'headers["set-cookie"]',
  'headers["x-pgg-requester-session"]',
  'headers["x-csrf-token"]',
  '*.authorization',
  '*.cookie',
  '*.password',
  '*.token',
  '*.headers.authorization',
  '*.headers.cookie',
  '*.headers["set-cookie"]',
  '*.headers["x-pgg-requester-session"]',
  '*.headers["x-csrf-token"]',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-pgg-requester-session"]',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
];

export function loggerOptions(level = 'info'): LoggerOptions {
  return {
    level,
    redact: { paths: LOG_REDACT_PATHS, censor: '[redacted]' },
    serializers: {
      req: (req: { method?: string; url?: string; id?: string }) => ({
        method: req.method,
        url: (req.url ?? '').split('?')[0],
        id: req.id,
      }),
      res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
      err: pino.stdSerializers.err,
    },
  };
}

export function createLogger(level = 'info', stream?: NodeJS.WritableStream): pino.Logger {
  return stream ? pino(loggerOptions(level), stream) : pino(loggerOptions(level));
}
