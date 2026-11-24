import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { jobErrorFields, sanitizeErrorMessage } from '../../src/job-error';
import { createLogger } from '../../src/logger';
// The background-job error log fields (diagnostic only): name, a reduced message and a short code where available; nothing that could carry a secret.
const here = path.dirname(fileURLToPath(import.meta.url));
const SECRET = 'S3cret-Value-For-Test-Only-9f2b'; // check-secrets:allow deliberate fake value
function capture() {
  const lines: string[] = [];
  const stream = { write: (s: string) => void lines.push(s) } as unknown as NodeJS.WritableStream;
  return { log: createLogger('info', stream), lines };
}

describe('jobErrorFields', () => {
  it('a normal Error: its name and its message', () => {
    expect(jobErrorFields(new Error('timeout exceeded when trying to connect'))).toEqual({ err: 'Error', errMessage: 'timeout exceeded when trying to connect' });
    expect(jobErrorFields(new TypeError('x is not a function'))).toEqual({ err: 'TypeError', errMessage: 'x is not a function' });
  });
  it('an error with a code (a SQLSTATE or a Node code): the code is kept, quoted values are removed from the message', () => {
    const pgLike = Object.assign(new Error('terminating connection due to idle-in-transaction timeout'), { code: '25P03', detail: `value ${SECRET}`, where: 'x', query: `select '${SECRET}'` });
    expect(jobErrorFields(pgLike)).toEqual({ err: 'Error', errMessage: 'terminating connection due to idle-in-transaction timeout', errCode: '25P03' });
    const withValue = Object.assign(new Error(`invalid input syntax for type uuid: "${SECRET}"`), { code: '22P02' });
    expect(jobErrorFields(withValue)).toEqual({ err: 'Error', errMessage: 'invalid input syntax for type uuid: "…"', errCode: '22P02' });
    expect(jobErrorFields(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:55532'), { code: 'ECONNREFUSED' })).errCode).toBe('ECONNREFUSED');
  });
  it('a code that is not a short plain code is dropped', () => {
    expect(jobErrorFields(Object.assign(new Error('m'), { code: `password=${SECRET}` })).errCode).toBeUndefined();
    expect(jobErrorFields(Object.assign(new Error('m'), { code: { nested: SECRET } })).errCode).toBeUndefined();
  });
  it('a non-Error thrown value is logged by its type only, never by its value', () => {
    expect(jobErrorFields(`token ${SECRET}`)).toEqual({ err: 'NonError', errType: 'string' });
    expect(jobErrorFields({ password: SECRET })).toEqual({ err: 'NonError', errType: 'object' });
    expect(jobErrorFields(undefined)).toEqual({ err: 'NonError', errType: 'undefined' });
    expect(jobErrorFields(null)).toEqual({ err: 'NonError', errType: 'null' });
    expect(jobErrorFields(42)).toEqual({ err: 'NonError', errType: 'number' });
  });
  it('never throws, even for an error whose fields throw when read, and an odd name is replaced', () => {
    const hostile = new Error('m');
    Object.defineProperty(hostile, 'message', { get() { throw new Error('boom'); } });
    expect(jobErrorFields(hostile)).toEqual({ err: 'UnloggableError' });
    const oddName = new Error('m');
    oddName.name = `name with spaces ${SECRET}`;
    expect(jobErrorFields(oddName).err).toBe('Error');
  });
});

describe('sanitizeErrorMessage', () => {
  it('removes URLs (with credentials), key=value secrets, quoted segments and long token-like values, and caps the length', () => {
    const out = sanitizeErrorMessage(`could not connect to postgres://pgg_app:${SECRET}@127.0.0.1:55532/pgg_public_check password=${SECRET} token: ${SECRET} name 'x' ${'A'.repeat(40)}`);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain('A'.repeat(40));
    expect(out).toContain('[url]');
    expect(out).toContain('password=[redacted]');
    expect(out).toContain('token=[redacted]');
    expect(sanitizeErrorMessage('x'.repeat(10).concat(' y'.repeat(300))).length).toBeLessThanOrEqual(200);
  });
});

describe('through the server logger', () => {
  it('keeps the job message and the error level, adds the fields, and writes no secret', () => {
    const { log, lines } = capture();
    const e = Object.assign(new Error(`could not read "${SECRET}" from postgresql://u:${SECRET}@h/db`), { code: '57P01' });
    log.error(jobErrorFields(e), 'monitor scan failed; it will run again');
    expect(lines).toHaveLength(1);
    const j = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(j.level).toBe(50);
    expect(j.msg).toBe('monitor scan failed; it will run again');
    expect(j.err).toBe('Error');
    expect(j.errCode).toBe('57P01');
    expect(j.errMessage).toBe('could not read "…" from [url]');
    expect(lines[0]).not.toContain(SECRET);
  });
});

describe('the four job handlers in src/index.ts', () => {
  it('use jobErrorFields (plus the pool counts) with their existing messages at the error level, and nothing else logs a job error', () => {
    const src = readFileSync(path.join(here, '..', '..', 'src', 'index.ts'), 'utf8');
    expect(src).toContain('const jobError = (err: unknown) => ({ ...jobErrorFields(err), pool: poolCounts(db) });');
    for (const msg of ['heartbeat write failed; it will run again', 'expiry sweep failed; it will run again', 'dispatch sweep failed; it will run again', 'monitor scan failed; it will run again']) {
      expect(src, msg).toContain(`app.log.error(jobError(err), '${msg}')`);
    }
    expect(src.match(/jobErrorFields\(err\)/g)).toHaveLength(1);
    expect(src.match(/jobError\(err\)/g)).toHaveLength(4);
    expect(src).not.toContain('(err as Error).name');
  });
});

describe('pool counts on job-failure lines', () => {
  it('add only three integer counts, and the line still carries no secret', () => {
    const { log, lines } = capture();
    const err = Object.assign(new Error(`connect failed for postgres://user:${SECRET}@host/db`), { code: 'ECONNREFUSED' });
    log.error({ ...jobErrorFields(err), pool: { total: 3, idle: 0, waiting: 2 } }, 'heartbeat write failed; it will run again');
    const j = JSON.parse(lines[0]!) as { pool: Record<string, unknown> };
    expect(Object.keys(j.pool).sort()).toEqual(['idle', 'total', 'waiting']);
    expect(Object.values(j.pool).every((v) => Number.isInteger(v))).toBe(true);
    expect(lines[0]).not.toContain(SECRET);
  });
  it('poolCounts gives nothing for a Db it did not create, so a missing pool never throws in a log call', async () => {
    const { poolCounts } = await import('../../src/db/pool');
    expect(poolCounts({} as never)).toBeUndefined();
  });
});
