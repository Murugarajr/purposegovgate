import { spawn } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/security/hash';
import { startHarness, type Harness } from './harness';
import { GOV } from './refund-kit';
import { REPO_ROOT, TEST_DB_NAME } from './test-target';
// T-02 (task 23): the operator command line for MCP tokens, run as a real process against the test database. The token goes to stdout once and alone; everything else goes to stderr.
let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.owner(`begin; set local session_replication_role = replica; delete from mcp_tokens; commit`);
  await h.close();
});
function operator(args: string[], env: Record<string, string | undefined> = {}) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const p = spawn(process.execPath, ['--import', 'tsx', path.join(REPO_ROOT, 'apps/server/src/operator.ts'), ...args], {
      cwd: REPO_ROOT, env: { ...process.env, PGG_DB_NAME: TEST_DB_NAME, PGG_OPERATOR_ID: 'operator-cli-test', ...env } as NodeJS.ProcessEnv,
    });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => resolve({ code, out, err }));
  });
}
describe('operator mcp-token issue | revoke | list', () => {
  it('issue prints the token once, alone, on stdout; the rest is on stderr; only the hash is stored; the audit event names the operator, not the token', async () => {
    const r = await operator(['mcp-token', 'issue', '--account', GOV.acct.admin, '--scopes', 'read:agents,read:alerts', '--ttl', '3']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/^pggr_[A-Za-z0-9_-]{43}\n$/); // `> file` captures exactly the token
    const token = r.out.trim();
    expect(r.err).not.toContain(token);
    expect(r.err).toMatch(/issued MCP token/);
    expect(r.err).toMatch(/owner-only file/);
    const rows = await h.owner<{ id: string; token_hash: string; scopes: string[]; created_by_operator: string; d: number }>(`select id, token_hash, scopes, created_by_operator, round(extract(epoch from (expires_at - created_at)) / 86400)::int as d from mcp_tokens where token_hash = $1`, [sha256Hex(token)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scopes: ['read:agents', 'read:alerts'], created_by_operator: 'operator-cli-test', d: 3 });
    const everything = JSON.stringify(await h.owner(`select * from audit_events where action = 'MCP_TOKEN_ISSUED'`)) + h.logs.join('');
    expect(everything).not.toContain(token);
    expect(everything).toContain('operator-cli-test');
    // The token works against the read API (the server was started by the harness against the same database).
    const call = await h.app.inject({ method: 'GET', url: '/api/v1/read/agents', headers: { authorization: `Bearer ${token}` } });
    expect(call.statusCode).toBe(200);
    // list shows the ID and prefix, never the token or the hash.
    const list = await operator(['mcp-token', 'list']);
    expect(list.code, list.err).toBe(0);
    expect(list.out).toContain(rows[0]!.id);
    expect(list.out).toContain(token.slice(0, 8));
    expect(list.out).not.toContain(token);
    expect(list.out).not.toContain(rows[0]!.token_hash);
    expect(list.out).toMatch(/ACTIVE/);
    // revoke by id, with a reason; the next call is refused.
    const rev = await operator(['mcp-token', 'revoke', rows[0]!.id, '--reason', 'cli test']);
    expect(rev.code, rev.err).toBe(0);
    expect((await h.app.inject({ method: 'GET', url: '/api/v1/read/agents', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
    expect((await operator(['mcp-token', 'list'])).out).toMatch(/REVOKED/);
    expect((await operator(['mcp-token', 'revoke', rows[0]!.id, '--reason', 'again'])).code).toBe(1);
  }, 120_000);
  it('refuses a missing operator identity, a missing argument, a bad scope and a bad lifetime, and prints no token', async () => {
    const noOp = await operator(['mcp-token', 'issue', '--account', GOV.acct.admin, '--scopes', 'read:agents'], { PGG_OPERATOR_ID: '' });
    expect(noOp.code).toBe(2);
    expect(noOp.out).toBe('');
    expect((await operator(['mcp-token', 'issue', '--scopes', 'read:agents'])).code).toBe(2);
    expect((await operator(['mcp-token', 'issue', '--account', GOV.acct.admin])).code).toBe(2);
    const badScope = await operator(['mcp-token', 'issue', '--account', GOV.acct.admin, '--scopes', 'write:all']);
    expect(badScope).toMatchObject({ code: 1, out: '' });
    expect(badScope.err).toMatch(/BAD_SCOPES/);
    const badTtl = await operator(['mcp-token', 'issue', '--account', GOV.acct.admin, '--scopes', 'read:agents', '--ttl', '45']);
    expect(badTtl).toMatchObject({ code: 1, out: '' });
    expect(badTtl.err).toMatch(/BAD_TTL/);
    expect((await operator(['mcp-token', 'revoke', 'x'])).code).toBe(2);
    expect((await operator(['mcp-token', 'nonsense'])).code).toBe(2);
  }, 120_000);
});
