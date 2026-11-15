import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ModelMessage } from '@pgg/core';
import { createHttpAdapter } from '../../src/model/adapter';
import { createFakeProvider } from '../../src/model/fake';
import { startProviderServer, type ProviderServer } from '../db/model-fakes';
// H-01 (task 17): every outcome of the single dispatch attempt maps to exactly one class (design 6.1), with exactly one outbound call and no
// redispatch. The classification table runs against a REAL local HTTP server (so plain fetch, redirect: 'error' and the abort path are the real
// ones) and against an injected fetch for failures a local server cannot produce (DNS). Nothing here reaches an external network.
const messages: ModelMessage[] = [{ role: 'system', content: 'fixed' }, { role: 'user', content: '{"ticket":{"id":"TCK-1","subject":"s","summary":"m"}}' }];
let srv: ProviderServer;
beforeAll(async () => { srv = await startProviderServer(); });
afterAll(async () => { await srv.close(); });
const adapter = (over: Partial<Parameters<typeof createHttpAdapter>[0]> = {}) => createHttpAdapter({ baseUrl: srv.url, model: 'demo-model', apiKey: 'TEST-PROVIDER-KEY-0001', timeoutMs: 5000, ...over }); // check-secrets:allow deliberate fake value
const json = (status: number, body: unknown) => (_req: unknown, res: import('node:http').ServerResponse) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
const ok = { choices: [{ message: { content: 'A fine draft reply for the customer to review.' } }] };
const providerError = { error: { message: 'bad request', type: 'invalid_request_error' } };
const table: { name: string; serve: Parameters<ProviderServer['next']>[0]; expected: object }[] = [
  { name: '2xx complete and valid', serve: json(200, ok), expected: { kind: 'COMPLETED', text: 'A fine draft reply for the customer to review.' } },
  { name: '2xx complete but malformed content', serve: json(200, { choices: [] }), expected: { kind: 'FAILED', failure: 'MALFORMED_PROVIDER_RESPONSE' } },
  { name: '2xx not JSON', serve: json(200, 'not json at all'), expected: { kind: 'FAILED', failure: 'MALFORMED_PROVIDER_RESPONSE' } },
  ...[400, 401, 403, 404, 413, 415, 422].map((s) => ({ name: `${s} with the provider's documented error body`, serve: json(s, providerError), expected: { kind: 'FAILED', failure: 'PROVIDER_REJECTED' } })),
  ...[400, 422].map((s) => ({ name: `${s} WITHOUT the provider error format (a proxy)`, serve: json(s, '<html>Bad gateway page</html>'), expected: { kind: 'UNKNOWN', cause: 'GATEWAY_4XX' } })),
  ...[408, 409, 429, 500, 502, 503, 504].map((s) => ({ name: `${s} is ambiguous even with a provider body`, serve: json(s, providerError), expected: { kind: 'UNKNOWN', cause: `HTTP_${s}` } })),
  { name: '3xx is not followed', serve: (_q, res) => { res.writeHead(302, { location: 'http://127.0.0.1:1/elsewhere' }); res.end(); }, expected: { kind: 'UNKNOWN', cause: 'TRANSPORT' } },
  { name: 'connection reset before a response', serve: (req) => { req.socket.destroy(); }, expected: { kind: 'UNKNOWN', cause: 'TRANSPORT' } },
  { name: 'truncated body', serve: (_q, res) => { res.writeHead(200, { 'content-type': 'application/json', 'content-length': '500' }); res.write('{"choices":'); setTimeout(() => res.socket?.destroy(), 10); }, expected: { kind: 'UNKNOWN', cause: 'TRUNCATED_BODY' } },
];
describe('H-01 classification table (design 6.1)', () => {
  it.each(table.map((t) => [t.name, t] as const))('%s', async (_name, t) => {
    const before = srv.requests.length;
    srv.next(t.serve);
    expect(await adapter().complete(messages)).toEqual(t.expected);
    expect(srv.requests.length - before).toBe(1); // exactly one outbound call, never a retry
  });
  it('connect failure (nothing listening) and a TLS handshake failure are conservatively ambiguous', async () => {
    expect(await adapter({ baseUrl: 'http://127.0.0.1:1/v1' }).complete(messages)).toEqual({ kind: 'UNKNOWN', cause: 'TRANSPORT' });
    expect(await adapter({ baseUrl: srv.url.replace('http://', 'https://') }).complete(messages)).toEqual({ kind: 'UNKNOWN', cause: 'TRANSPORT' }); // TLS to a plain-text server
  });
  it('DNS failure is conservatively ambiguous (injected fetch: no resolver is involved)', async () => {
    const err = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    expect(await adapter({ fetchImpl: (async () => { throw err; }) as unknown as typeof fetch }).complete(messages)).toEqual({ kind: 'UNKNOWN', cause: 'TRANSPORT' });
  });
  it('abort at the model timeout is ambiguous: the timer is injected, so no wall-clock time passes', async () => {
    let fire!: () => void;
    const hang = (async (_u: unknown, init?: RequestInit) => new Promise<Response>((_res, rej) => { init!.signal!.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))); })) as unknown as typeof fetch;
    const a = adapter({ fetchImpl: hang, startTimer: (fn) => { fire = fn; return () => undefined; } });
    const p = a.complete(messages);
    fire();
    expect(await p).toEqual({ kind: 'UNKNOWN', cause: 'TIMEOUT' });
  });
  it('one call per complete(): no retry wrapper, redirects are errors, and the credential goes only to the configured endpoint', async () => {
    const seen: RequestInit[] = [];
    const f = (async (_u: unknown, init?: RequestInit) => { seen.push(init!); return new Response(JSON.stringify(ok), { status: 200 }); }) as unknown as typeof fetch;
    await adapter({ fetchImpl: f }).complete(messages);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.redirect).toBe('error');
    expect((seen[0]!.headers as Record<string, string>).authorization).toBe('Bearer TEST-PROVIDER-KEY-0001');
    const body = JSON.parse(String(seen[0]!.body)) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'temperature']); // the messages and nothing else
    const sent = await (async () => { srv.next(json(200, ok)); await adapter().complete(messages); return srv.requests.at(-1)!; })();
    expect(sent.authorization).toBe('Bearer TEST-PROVIDER-KEY-0001');
    expect(sent.body).not.toContain('TEST-PROVIDER-KEY');
  });
  it('the default fake is deterministic, needs no credential, makes no network call, and counts its calls', async () => {
    const fake = createFakeProvider();
    const a = await fake.complete(messages);
    const b = await fake.complete(messages);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ kind: 'COMPLETED' });
    expect(fake.calls).toBe(2);
  });
});
