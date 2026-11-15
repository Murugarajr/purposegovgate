import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// Owner decision on the reset export (checkpoint 31 preparation): it must not read model outputs, credentials, tokens or raw parameters. The database refuses the operator role those reads (db.roles
// and the O-02 export test prove that from the outside); this test proves from the inside that the reset code never even names them, so a later edit that adds one fails here first.
const SRC = path.join(fileURLToPath(new URL('../../src/reset/', import.meta.url)));
const code = (file: string) =>
  readFileSync(path.join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '')).join('\n');
/** The query text of a file: its sql templates, Kysely table names and select lists. Prose in strings (the export's own notes say what it leaves out) is not a query. */
const queries = (src: string) =>
  [...src.matchAll(/sql(?:<[^`]*?>)?`([^`]*)`/g)].map((m) => m[1]).concat([...src.matchAll(/\.(?:selectFrom|insertInto|updateTable)\(([^)]*)\)/g)].map((m) => m[1]!), [...src.matchAll(/\.select\(([^)]*)\)/g)].map((m) => m[1]!)).join('\n');
const tablesOf = (src: string) => new Set([...src.matchAll(/\b(?:from|join|into|update)\s+(?:pgg\.)?([a-z_]+)\b/gi)].map((m) => m[1]!.toLowerCase()).filter((t) => /_/.test(t) || ['decisions', 'system_state'].includes(t)));
const FORBIDDEN = ['model_outputs', 'late_results', 'draft_checks', 'mcp_tokens', 'token_hash', 'key_hash', 'password_hash', 'material_params', 'request_digest', 'digest_key', 'sessions', 'requester_session_refs',
  'idempotency_mappings', 'idempotency_key', 'hr_records_demo', 'payload_summary', 'findings', 'integrations', 'accounts', 'rule_scope_values', 'applicable_rule_set'];

describe('what the reset code reads', () => {
  it.each(['export.ts', 'quiescence.ts', 'commands.ts'])('%s never names a protected table or column', (file) => {
    const src = queries(code(file));
    expect(src.length, `${file} has queries to check`).toBeGreaterThan(0);
    for (const name of FORBIDDEN) expect(src, `${file} mentions ${name}`).not.toMatch(new RegExp(`\\b${name}\\b`, 'i'));
  });
  it('the export reads only the tables the operator role may read, and the audit events without their payload', () => {
    expect([...tablesOf(code('export.ts'))].sort()).toEqual(['action_requests', 'approval_tasks', 'audit_events', 'decisions', 'dispatch_leases', 'execution_attempts', 'operation_receipts']);
    expect(code('export.ts')).not.toMatch(/select[^;`]*\*[^;`]*from/i); // no select *: every column is named
  });
  it('the teardown, which runs as the database owner, touches only system state, heartbeats, leases and the reset events of the audit trail', () => {
    const raw = code('teardown.ts');
    // the teardown runs plain strings through a pg client: every string given to query(), and the constant that holds the lease query
    const src = [...raw.matchAll(/query(?:<[^>]*>)?\(\s*([`'])([\s\S]*?)\1/g)].map((m) => m[2]).concat([...raw.matchAll(/const SQL_\w+ = '([^']*)'/g)].map((m) => m[1]!)).join('\n');
    expect(src).toMatch(/DROP SCHEMA pgg CASCADE/);
    expect([...tablesOf(src)].sort()).toEqual(['audit_events', 'dispatch_leases', 'process_heartbeats', 'system_state']);
    expect(code('teardown.ts')).toMatch(/action like 'ENVIRONMENT_RESET_%'/); // only this reset's events are read from the audit trail
    for (const name of ['model_outputs', 'mcp_tokens', 'material_params', 'request_digest', 'password_hash', 'key_hash', 'sessions', 'findings']) expect(src, name).not.toMatch(new RegExp(`\\b${name}\\b`, 'i'));
  });
});
