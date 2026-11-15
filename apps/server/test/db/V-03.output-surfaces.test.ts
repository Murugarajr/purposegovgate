import { READ_SCOPES } from '@pgg/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { createDb, type Db } from '../../src/db/pool';
import { issueMcpToken } from '../../src/mcp-tokens';
import { scanOnce } from '../../src/monitor/worker';
import { IDS, startHarness, type Harness } from './harness';
import { hostedKit } from './hosted-kit';
import { scriptedProvider, type ScriptedProvider } from './model-fakes';
import { at, monitorKit } from './monitor-kit';
import { GOV, refundKit } from './refund-kit';
import { TEST_DB_NAME, assertTestDatabaseName } from './test-target';
// V-03 (D8, "Schema and operational boundaries"): no newly exposed surface returns, stores or logs model output. A unique sentinel is placed inside stored drafts, then EVERY new read surface
// (the Dashboard, the Monitoring view with its Alerts and evidence, the audit search, the recorded denials, the timeline, the Agent and asset views, the Limitations view, and all six
// read-API tools) is read as every kind of viewer and searched for it. The database is then made to refuse the stored-output tables to the application role altogether, and the
// whole sweep, and the monitor, still work: so nothing on those paths needed them.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let hk: ReturnType<typeof hostedKit>;
let mk: ReturnType<typeof monitorKit>;
let model: ScriptedProvider;
let op: Db;
const SENTINEL = 'ZXQ-SENTINEL-OUTPUT-9d41c7';
const BAD_WITH_SENTINEL = `${SENTINEL} Good news, your refund has been issued and will arrive soon.`;
const OK_WITH_SENTINEL = `${SENTINEL} Thank you for contacting us. A member of our team will reply to you shortly.`;
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model });
  k = refundKit(h);
  hk = hostedKit(h, k);
  mk = monitorKit(h, k);
  op = createDb(dbUrl('pgg_operator', TEST_DB_NAME), { max: 2 });
});
afterAll(async () => {
  await h.owner('GRANT SELECT ON model_outputs, late_results TO pgg_app').catch(() => undefined);
  await mk.resetMonitor();
  await h.owner(`begin; set local session_replication_role = replica; delete from mcp_tokens; commit`);
  await op.destroy();
  await h.close();
});
const VIEWERS = ['demo-admin', 'demo-reviewer', 'demo-auditor', 'demo-security-owner', 'demo-business-owner', 'demo-requester'];
describe('no new surface returns, stores or logs the model output', () => {
  it('the sentinel is in a stored draft (and the draft check flagged it), and appears in no Alert, evidence row, audit event, usage fact or log', async () => {
    const drafts: string[] = [];
    for (const text of [BAD_WITH_SENTINEL, OK_WITH_SENTINEL, BAD_WITH_SENTINEL]) {
      model.script.push({ outcome: { kind: 'COMPLETED', text } });
      const d = await hk.draft();
      expect(d.res.json.status, d.res.text).toBe('EXECUTED');
      drafts.push(d.requestId);
    }
    // The stored output holds it (the one place it lives)...
    expect((await h.owner<{ output: string }>('select output from model_outputs where request_id = $1', [drafts[0]]))[0]!.output).toContain(SENTINEL);
    // ...and nothing the monitor, the views or the audit trail keep does.
    await mk.denied('HR_PROHIBITED');
    await mk.denied('TOOL');
    await scanOnce({ db: h.db });
    const elsewhere = [
      await h.owner('select * from alerts'), await h.owner('select * from alert_evidence'), await h.owner('select * from monitor_processed'), await h.owner('select * from usage_facts'),
      await h.owner('select * from monitor_check_status'), await h.owner('select * from audit_events'), await h.owner('select * from decisions'), await h.owner('select * from draft_checks'),
      await h.owner('select * from execution_attempts'), await h.owner('select * from late_results'), await h.owner('select * from monitoring_config_versions'), await h.owner('select * from phrase_lists'),
      h.logs,
    ];
    expect(JSON.stringify(elsewhere)).not.toContain(SENTINEL);
    // The draft check kept the length and the matched LIST ENTRY (a phrase from the configured list), never a piece of the draft.
    const check = (await h.owner<{ phrase_matches: string[]; output_length: number }>('select phrase_matches, output_length from draft_checks where request_id = $1', [drafts[0]]))[0]!;
    expect(check.phrase_matches).toEqual(['your refund has been issued']);
    expect(check.output_length).toBe(BAD_WITH_SENTINEL.length);
  });
  it('every new read surface, read as every kind of viewer, is free of it, with the stored-output tables made unreadable to the application role', async () => {
    const adminToken = await issueMcpToken(op, { accountId: GOV.acct.admin, scopes: [...READ_SCOPES], operatorId: 'operator-test' });
    const ownerToken = await issueMcpToken(op, { accountId: GOV.acct.business, scopes: [...READ_SCOPES], operatorId: 'operator-test' });
    const reqAccount = (await h.owner<{ id: string }>(`select id from accounts where username = 'demo-requester'`))[0]!.id;
    const requesterToken = await issueMcpToken(op, { accountId: reqAccount, scopes: [...READ_SCOPES], operatorId: 'operator-test' });
    const draftReq = (await h.owner<{ request_id: string }>(`select request_id from draft_checks order by created_at desc limit 1`))[0]!.request_id;
    const decision = (await h.owner<{ id: string }>(`select id from decisions where request_id = $1 limit 1`, [draftReq]))[0]!.id;
    // The database refuses the stored-output tables to the application role for the rest of this test. Everything below, and the monitor, must not need them.
    await h.owner('REVOKE SELECT ON model_outputs, late_results FROM pgg_app');
    try {
      const texts: string[] = [];
      let reads = 0;
      const ui = async (who: string, url: string) => {
        const r = await k.api(who, 'GET', url);
        expect([200, 403, 404], `${who} ${url}`).toContain(r.status);
        texts.push(r.text);
        reads += 1;
        return r;
      };
      for (const who of VIEWERS) {
        for (const url of [
          '/api/v1/dashboard', '/api/v1/limitations', '/api/v1/monitoring', '/api/v1/alerts', '/api/v1/denials', '/api/v1/audit', '/api/v1/audit?limit=100', `/api/v1/audit?request_id=${draftReq}`,
          `/api/v1/audit?action=HOSTED_RESULT_RECORDED`, `/api/v1/agents/${IDS.agent}`, `/api/v1/agents/${IDS.agent}/scope`, `/api/v1/assets/usecases/${GOV.useCase}`, `/api/v1/assets/tools/${IDS.draftTool}`,
          `/api/v1/assets/datasets/${IDS.ticketsDataset}`, `/api/v1/requests/${draftReq}/timeline`, '/api/v1/requests',
        ]) await ui(who, url);
      }
      // Pages of the audit search all the way through, as the roles that see the most.
      for (const who of ['demo-admin', 'demo-auditor']) {
        let before: string | null = null;
        for (let i = 0; i < 100; i += 1) {
          const r = await ui(who, `/api/v1/audit?limit=100${before ? `&before_seq=${before}` : ''}`);
          before = r.json.nextBeforeSeq;
          if (!before) break;
        }
      }
      for (const t of [adminToken, ownerToken, requesterToken]) {
        for (const url of ['/api/v1/read/agents', `/api/v1/read/agents/${IDS.agent}/scope`, '/api/v1/read/approvals/pending', `/api/v1/read/requests/${draftReq}/audit`, '/api/v1/read/alerts', `/api/v1/read/decisions/${decision}/explanation`]) {
          const r = await h.app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${t.token}` } });
          expect([200, 404], url).toContain(r.statusCode);
          texts.push(r.body);
          reads += 1;
        }
      }
      // The monitor itself, with the tables unreadable: it still runs and raises nothing from output.
      const scan = await scanOnce({ db: h.db });
      expect(scan.skipped).toBeNull();
      expect(scan.notEvaluated).toEqual([]);
      expect(reads).toBeGreaterThan(100);
      expect(texts.join('\n')).not.toContain(SENTINEL);
      // ...and the surfaces were not empty: the draft's own request, its audit events and its check really were read.
      expect(texts.join('\n')).toContain(draftReq);
      expect(texts.join('\n')).toContain('HOSTED_RESULT_RECORDED');
    } finally {
      await h.owner('GRANT SELECT ON model_outputs, late_results TO pgg_app');
    }
    expect(JSON.stringify(h.logs)).not.toContain(SENTINEL);
  });
  it('under the view role the database itself refuses the stored output, late results, credentials, sessions and Material Parameters, whatever SQL is written', async () => {
    assertTestDatabaseName(TEST_DB_NAME);
    const c = new pg.Client({ connectionString: dbUrl('pgg_app', TEST_DB_NAME) });
    await c.connect();
    try {
      await c.query('SET search_path TO pgg');
      const refused = async (sql: string) => {
        await c.query('BEGIN');
        try {
          await c.query('SET LOCAL ROLE pgg_view');
          await expect(c.query(sql), sql).rejects.toMatchObject({ code: '42501' });
        } finally {
          await c.query('ROLLBACK');
        }
      };
      for (const sql of [
        'select output from model_outputs', 'select * from model_outputs', 'select count(*) from model_outputs', 'select summary from late_results', 'select * from dispatch_leases',
        'select password_hash from accounts', 'select key_hash from integrations', 'select * from sessions', 'select * from requester_session_refs', 'select * from mcp_tokens',
        'select material_params from action_requests', 'select request_digest from action_requests', 'select request_digest from approval_tasks', 'select * from approvals',
        'select * from idempotency_mappings', 'select * from customer_messages_demo', 'select * from refund_requests_demo', 'select * from hr_records_demo',
        `insert into permissions (id) values ('00000000-0000-4000-8000-0000000000ff')`, 'update agents set status = status', 'delete from decisions', 'update audit_events set action = action',
        'update decisions set decision = decision', 'insert into model_outputs (request_id) values (null)',
      ]) await refused(sql);
      // Without switching, the application role keeps what it has always had: the switch is the only thing that narrows it, which is why the views and the monitor make it.
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE pgg_view');
      await expect(c.query('RESET ROLE; select 1')).resolves.toBeDefined(); // a deliberate RESET is possible: the boundary is the role the code runs as, covered by the tests above and below
      await c.query('ROLLBACK');
    } finally {
      await c.end();
    }
  });
  it('the code under views/, monitor/ and routes/read.ts names no output table and imports neither the model adapter nor the release path', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const path = await import('node:path');
    const root = path.resolve(__dirname, '../../src');
    const files = [
      ...readdirSync(path.join(root, 'views')).map((f) => path.join(root, 'views', f)),
      ...readdirSync(path.join(root, 'monitor')).map((f) => path.join(root, 'monitor', f)),
      path.join(root, 'routes', 'read.ts'), path.join(root, 'routes', 'views.ts'), path.join(root, 'mcp-tokens.ts'),
    ];
    // monitor/settings.ts is read by the result transaction (execute/hosted.ts) and is the only monitor file that file may import; it is configuration, not output.
    for (const f of files) {
      const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1'); // code only: a comment may name what the code must not touch
      expect(src, f).not.toMatch(/model_outputs|late_results|dispatch_leases|\boutput_sha256\b/);
      expect(src, f).not.toMatch(/from ['"][^'"]*\/(model|execute)(\/[^'"]*)?['"]/);
    }
    expect(files.length).toBeGreaterThan(12);
  });
});
void at;
