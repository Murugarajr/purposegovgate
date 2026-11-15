import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiError, createReadClient, parseApiOrigin } from './client';
import { createMcpServer } from './server';
import { TOOLS, TOOL_NAMES } from './tools';
// T-01 / O-03 (apps/mcp side, task 23): exactly six read-only tools, every call one GET to one configured origin, the token never printed or forwarded, a redirect never followed.
const TOKEN = `pggr_${'A'.repeat(43)}`;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const id = '00000000-0000-4000-8000-0000000000d1';
interface Seen { method: string; url: string; headers: Record<string, string>; redirect?: string }
function recorder(reply: (url: string) => { status?: number; body?: unknown; headers?: Record<string, string> } = () => ({ body: { ok: true } })) {
  const seen: Seen[] = [];
  const fetchImpl = (async (input: URL | string, init?: RequestInit) => {
    seen.push({ method: init?.method ?? 'GET', url: String(input), headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)), redirect: init?.redirect });
    const r = reply(String(input));
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } });
  }) as typeof fetch;
  return { seen, fetchImpl };
}
async function connected(fetchImpl: typeof fetch) {
  const client = createReadClient({ baseUrl: 'http://127.0.0.1:4000', token: TOKEN, fetchImpl });
  const server = createMcpServer(client);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const c = new Client({ name: 'test', version: '0' });
  await c.connect(b);
  return { c, close: async () => { await c.close(); await server.close(); } };
}
describe('the tool surface: exactly the six approved read-only tools and nothing else (D1, R22.2)', () => {
  it('lists exactly the six names, each annotated read-only, and advertises no resources, prompts or write tool', async () => {
    const { c, close } = await connected(recorder().fetchImpl);
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['explain_decision', 'get_agent_scope', 'get_pending_approvals', 'get_request_audit_timeline', 'list_agents', 'list_alerts_and_violations']);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false)).toBe(true);
    expect(JSON.stringify(tools)).not.toMatch(/"(approve|reject|suspend|resume|revoke|delete|reset|write|create|update)[a-z_]*"/i);
    const caps = c.getServerCapabilities() ?? {};
    expect(Object.keys(caps)).toEqual(['tools']); // no resources, no prompts, no logging, no completions
    await close();
  });
  it('each tool is one GET of its own route, carrying the token and never following a redirect', async () => {
    const r = recorder();
    const { c, close } = await connected(r.fetchImpl);
    const calls: [string, Record<string, unknown>, string][] = [
      ['list_agents', { limit: 5 }, '/api/v1/read/agents?limit=5'],
      ['get_agent_scope', { agent_id: id }, `/api/v1/read/agents/${id}/scope`],
      ['get_pending_approvals', {}, '/api/v1/read/approvals/pending'],
      ['get_request_audit_timeline', { request_id: id, limit: 50 }, `/api/v1/read/requests/${id}/audit?limit=50`],
      ['list_alerts_and_violations', { kind: 'denials' }, '/api/v1/read/alerts?kind=denials'],
      ['explain_decision', { decision_id: id }, `/api/v1/read/decisions/${id}/explanation`],
    ];
    for (const [name, args] of calls) {
      const res = await c.callTool({ name, arguments: args });
      expect(res.isError, name).toBeFalsy();
    }
    expect(r.seen.map((s) => s.url.replace('http://127.0.0.1:4000', ''))).toEqual(calls.map((x) => x[2]));
    expect(r.seen.every((s) => s.method === 'GET' && s.redirect === 'error' && s.headers.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(calls).toHaveLength(TOOLS.length); // every tool was exercised
    await close();
  });
  it('rejects invalid or unbounded input without calling the server, and never echoes a value back', async () => {
    const r = recorder();
    const { c, close } = await connected(r.fetchImpl);
    const bad: [string, Record<string, unknown>][] = [
      ['get_agent_scope', { agent_id: 'not-a-uuid' }],
      ['get_agent_scope', { agent_id: `${id}/../../x` }],
      ['list_agents', { limit: 100000 }],
      ['list_agents', { limit: 0 }],
      ['get_request_audit_timeline', { request_id: id, limit: 201 }],
      ['list_alerts_and_violations', { kind: 'everything' }],
      ['list_agents', { unexpected: 'x' }],
      ['explain_decision', {}],
    ];
    for (const [name, args] of bad) {
      const res = await c.callTool({ name, arguments: args }).catch((e) => ({ isError: true, content: [{ type: 'text', text: String(e.message) }] }));
      expect(res.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
    }
    expect(r.seen).toHaveLength(0);
    await close();
  });
  it('a server error, a refusal or a missing scope becomes fixed text: never the response body, a header or the token', async () => {
    for (const [status, text] of [[401, /not accepted/], [403, /scope/], [404, /not visible/], [500, /could not answer/]] as const) {
      const r = recorder(() => ({ status, body: { error: 'secret detail', echo: TOKEN } }));
      const { c, close } = await connected(r.fetchImpl);
      const res = await c.callTool({ name: 'list_agents', arguments: {} });
      expect(res.isError).toBe(true);
      const t = JSON.stringify(res.content);
      expect(t).toMatch(text);
      expect(t).not.toContain('secret detail');
      expect(t).not.toContain(TOKEN);
      await close();
    }
  });
  it('the source has no write method, no database driver and no way to reach another origin', () => {
    const files = readdirSync(HERE).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    const src = files.map((f) => readFileSync(path.join(HERE, f), 'utf8')).join('\n');
    expect(src).not.toMatch(/method:\s*['"](POST|PUT|PATCH|DELETE)['"]/i);
    expect(src).not.toMatch(/from ['"](pg|kysely|@pgg\/server)['"]/);
    expect(src).toMatch(/redirect: 'error'/);
    expect(src).not.toMatch(/process\.stdout\.write|console\.log/); // stdout carries the protocol only
    for (const t of TOOLS) expect(t.path({ agent_id: id, request_id: id, decision_id: id })).toMatch(/^\/api\/v1\/read\//);
    expect(TOOL_NAMES).toHaveLength(6);
  });
});
describe('the client: one configured origin, no credential forwarding', () => {
  it('accepts https and a loopback http origin, and rejects everything else without echoing the value', () => {
    expect(parseApiOrigin('https://governance.example.com')).toBe('https://governance.example.com');
    expect(parseApiOrigin('http://127.0.0.1:4000/')).toBe('http://127.0.0.1:4000');
    expect(parseApiOrigin('http://localhost:4000')).toBe('http://localhost:4000');
    for (const bad of ['http://governance.example.com', 'ftp://127.0.0.1', 'file:///etc/passwd', 'https://user:pass@host', 'https://host/path', 'https://host?x=1', 'https://host#f', 'not a url', '', undefined]) {
      expect(() => parseApiOrigin(bad as string | undefined), String(bad)).toThrow(ApiError);
    }
    try {
      parseApiOrigin('https://user:SECRETPW@host');
    } catch (e) {
      expect((e as Error).message).not.toContain('SECRETPW');
    }
  });
  it('refuses a token that is not a read token, without echoing it', () => {
    const wrong = 'pgg_int_SUPERSECRETVALUE1234567890'; // check-secrets:allow deliberate fake value
    expect(() => createReadClient({ baseUrl: 'http://127.0.0.1:4000', token: wrong })).toThrow(/not a PurposeGovGate read token/);
    try {
      createReadClient({ baseUrl: 'http://127.0.0.1:4000', token: wrong });
    } catch (e) {
      expect((e as Error).message).not.toContain('SUPERSECRET');
    }
    expect(() => createReadClient({ baseUrl: 'http://127.0.0.1:4000', token: undefined })).toThrow(/PGG_MCP_TOKEN is required/);
  });
  it('refuses a path outside /api/v1/read/ or one that could change the origin', async () => {
    const r = recorder();
    const client = createReadClient({ baseUrl: 'http://127.0.0.1:4000', token: TOKEN, fetchImpl: r.fetchImpl });
    for (const p of ['/api/v1/requests', '//evil.example/api/v1/read/x', '/api/v1/read/../session', 'https://evil.example/api/v1/read/agents', '/api/v1/read/agents?x=1', '/gw/v1/actions']) {
      await expect(client.get(p), p).rejects.toMatchObject({ kind: 'DESTINATION' });
    }
    expect(r.seen).toHaveLength(0);
  });
  it('a redirect (thrown by fetch, or a 3xx answer) is an error: the credential is not forwarded and nothing follows', async () => {
    const thrown = createReadClient({
      baseUrl: 'http://127.0.0.1:4000', token: TOKEN,
      fetchImpl: (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: new Error('unexpected redirect') }); }) as unknown as typeof fetch,
    });
    await expect(thrown.get('/api/v1/read/agents')).rejects.toMatchObject({ kind: 'REDIRECT' });
    const answered = createReadClient({ baseUrl: 'http://127.0.0.1:4000', token: TOKEN, fetchImpl: recorder(() => ({ status: 302, headers: { location: 'https://evil.example/' } })).fetchImpl });
    await expect(answered.get('/api/v1/read/agents')).rejects.toMatchObject({ kind: 'REDIRECT' });
  });
  it('limits the size of a response', async () => {
    const big = createReadClient({ baseUrl: 'http://127.0.0.1:4000', token: TOKEN, maxBytes: 100, fetchImpl: recorder(() => ({ body: { x: 'y'.repeat(500) } })).fetchImpl });
    await expect(big.get('/api/v1/read/agents')).rejects.toMatchObject({ kind: 'TOO_LARGE' });
  });
});
describe('over real HTTP: a redirect to another host never receives the token', () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections?.(); s.close(() => r()); })));
  });
  const listen = async (handler: Parameters<typeof createServer>[1]) => {
    const s = createServer(handler);
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return { server: s, url: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
  };
  it('the first server redirects, the second records what it receives: nothing', async () => {
    const received: string[] = [];
    const evil = await listen((req, res) => { received.push(`${req.method} ${req.url} ${req.headers.authorization ?? ''}`); res.end('{}'); });
    const first = await listen((_req, res) => { res.writeHead(302, { location: `${evil.url}/api/v1/read/agents` }); res.end(); });
    const client = createReadClient({ baseUrl: first.url, token: TOKEN });
    await expect(client.get('/api/v1/read/agents')).rejects.toMatchObject({ kind: 'REDIRECT' });
    expect(received).toEqual([]);
  });
  it('a real stdio process: lists the six tools, calls one with one GET, and writes the token nowhere (stdout is the protocol only)', async () => {
    const requests: string[] = [];
    const api = await listen((req, res) => { requests.push(`${req.method} ${req.url} ${req.headers.authorization}`); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ total: 0, agents: [] })); });
    const stderr: string[] = [];
    const transport = new StdioClientTransport({
      command: process.execPath, args: ['--import', 'tsx', path.join(HERE, 'index.ts')], cwd: path.resolve(HERE, '..'), stderr: 'pipe',
      env: { PATH: process.env.PATH ?? '', PGG_API_URL: api.url, PGG_MCP_TOKEN: TOKEN },
    });
    transport.stderr?.on('data', (d) => stderr.push(String(d)));
    const c = new Client({ name: 'stdio-test', version: '0' });
    await c.connect(transport);
    try {
      expect((await c.listTools()).tools).toHaveLength(6);
      const res = await c.callTool({ name: 'list_agents', arguments: { limit: 3 } });
      expect(res.isError).toBeFalsy();
      expect(JSON.parse((res.content as { text: string }[])[0]!.text)).toEqual({ total: 0, agents: [] });
      expect(requests).toEqual([`GET /api/v1/read/agents?limit=3 Bearer ${TOKEN}`]);
    } finally {
      await c.close();
    }
    expect(stderr.join('')).not.toContain(TOKEN);
    expect(stderr.join('')).toMatch(/read-only server ready/);
  }, 60_000);
  it('with a bad configuration the process exits 1, says which variable is wrong, prints nothing on stdout and never prints the value', async () => {
    const run = (env: Record<string, string>) => new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const p = spawn(process.execPath, ['--import', 'tsx', path.join(HERE, 'index.ts')], { cwd: path.resolve(HERE, '..'), env: { PATH: process.env.PATH ?? '', ...env } });
      let out = '';
      let err = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (err += d));
      p.on('close', (code) => resolve({ code, out, err }));
    });
    const a = await run({ PGG_API_URL: 'http://evil.example.com', PGG_MCP_TOKEN: TOKEN });
    expect(a).toMatchObject({ code: 1, out: '' });
    expect(a.err).toMatch(/PGG_API_URL/);
    expect(a.err).not.toContain(TOKEN);
    const b = await run({ PGG_API_URL: 'http://127.0.0.1:1', PGG_MCP_TOKEN: 'pgg_int_wrongkindofcredential1234567890' }); // check-secrets:allow deliberate fake value
    expect(b).toMatchObject({ code: 1, out: '' });
    expect(b.err).toMatch(/PGG_MCP_TOKEN/);
    expect(b.err).not.toContain('wrongkindofcredential');
  }, 60_000);
});
