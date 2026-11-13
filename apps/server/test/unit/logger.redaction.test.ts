import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/logger';

function capture() {
  const lines: string[] = [];
  const stream = { write: (s: string) => void lines.push(s) } as unknown as NodeJS.WritableStream;
  return { log: createLogger('info', stream), text: () => lines.join('\n') };
}

describe('logger.redaction', () => {
  it('redacts credential headers wherever they appear in a logged object', () => {
    const { log, text } = capture();
    const secret = 'SUPER-SECRET-VALUE-123'; // check-secrets:allow deliberate fake value
    log.info({ authorization: secret, cookie: secret, 'set-cookie': secret, 'x-pgg-requester-session': secret, 'x-csrf-token': secret }, 'top level');
    log.info({ headers: { authorization: secret, cookie: secret, 'x-pgg-requester-session': secret, 'x-csrf-token': secret } }, 'headers');
    log.info({ req: { headers: { authorization: secret, cookie: secret } } }, 'nested req');
    log.info({ res: { headers: { 'set-cookie': secret } } }, 'response');
    log.info({ ctx: { password: secret, token: secret, authorization: secret } }, 'one level down');
    expect(text()).not.toContain(secret);
    expect(text()).toContain('[redacted]');
  });

  it('request serializer drops query strings and everything but method, path and id', () => {
    const { log, text } = capture();
    log.info({ req: { method: 'GET', url: '/gw/v1/actions?token=QUERY-SECRET', id: 'req-1', headers: { host: 'x' }, remoteAddress: '203.0.113.9' } }, 'request');
    expect(text()).not.toContain('QUERY-SECRET');
    expect(text()).not.toContain('203.0.113.9');
    expect(text()).toContain('/gw/v1/actions');
  });
});
