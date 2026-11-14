import { uuidv7 } from '@pgg/core';
import pg from 'pg';
import { dbUrl } from '../../src/config/db-urls';
import { IDS, type Harness } from './harness';
import { TEST_DB_NAME, assertTestDatabaseName } from './test-target';

const ORIGIN = 'http://localhost:4000';

/** Ids of the seeded governance entities that S3 tests use. */
export const GOV = {
  useCase: '00000000-0000-4000-8000-0000000000c1',
  acct: {
    admin: '00000000-0000-4000-8000-0000000000a1', requester: '00000000-0000-4000-8000-0000000000a2',
    business: '00000000-0000-4000-8000-0000000000a3', data: '00000000-0000-4000-8000-0000000000a4',
    security: '00000000-0000-4000-8000-0000000000a5',
  },
} as const;
export interface Submitted {
  requestId: string;
  key: string;
  taskId: string;
  digest: string;
  ref: string;
  body: Record<string, any>;
  status: number;
}

/** Helpers for the S2 refund flow. Everything goes through the real HTTP API; state changes that S3 will own use `govern`. */
export function refundKit(h: Harness) {
  const owner = h.owner;
  const one = async <T,>(text: string, params: unknown[] = []) => (await owner<T>(text, params))[0];
  const count = async (text: string, params: unknown[] = []) => Number((await owner<{ n: string }>(text, params))[0]!.n);

  const refundBody = (overrides: Record<string, unknown> = {}, params: Record<string, string> = {}) =>
    h.body({
      action_type: 'TOOL_INVOCATION', resource_type: 'TOOL', resource_id: IDS.refundTool, operation: 'FINANCIAL', requested_fields: [],
      params: { amount_minor: '1250', currency: 'GBP', target_id: 'TCK-1042', ...params }, ...overrides,
    });

  async function login(username: string) {
    const res = await h.app.inject({
      method: 'POST', url: '/api/v1/login', headers: { origin: ORIGIN, 'content-type': 'application/json' },
      payload: JSON.stringify({ username, password: h.secrets.passwords[username] }),
    });
    if (res.statusCode !== 200) throw new Error(`login failed for ${username}: ${res.statusCode}`);
    return { cookie: String(res.headers['set-cookie']).split(';')[0]!, csrf: JSON.parse(res.body).csrfToken as string };
  }

  const sessions = new Map<string, { cookie: string; csrf: string }>();
  /** A real HTTP call to the human API as `who` (cookie session and CSRF token). Sessions are cached per user. */
  async function api(who: string, method: 'GET' | 'POST', url: string, body?: unknown, opts: { csrf?: boolean; origin?: string | null } = {}) {
    let sess = sessions.get(who);
    if (!sess) {
      sess = await login(who);
      sessions.set(who, sess);
    }
    const headers: Record<string, string> = { cookie: sess.cookie };
    if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
    if (method === 'POST') headers['content-type'] = 'application/json';
    if (opts.csrf !== false && method === 'POST') headers['x-csrf-token'] = sess.csrf;
    const res = await h.app.inject({ method, url, headers, ...(method === 'POST' ? { payload: JSON.stringify(body ?? {}) } : {}) });
    let json: any = null;
    try { json = JSON.parse(res.body); } catch { /* not JSON */ }
    return { status: res.statusCode, json, text: res.body, headers: res.headers };
  }
  const gov = (who: string, path: string, body: unknown) => api(who, 'POST', `/api/v1/governance/${path}`, body);
  const taskOf = (requestId: string) => one<{ id: string; status: string; request_digest: Buffer; expires_at: Date; required_role: string }>(`select * from approval_tasks where request_id = $1`, [requestId]);
  const approvalOf = (requestId: string) => one<{ id: string; status: string; invalidation_reason: string | null; approver_account_id: string; expires_at: Date }>(`select * from approvals where request_id = $1`, [requestId]);
  const requestOf = (requestId: string) => one<{ status: string; primary_reason_code: string | null; previous_status: string | null }>(`select status, primary_reason_code, previous_status from action_requests where id = $1`, [requestId]);
  const refundRows = (requestId?: string) => (requestId ? count(`select count(*) n from refund_requests_demo where request_id = $1`, [requestId]) : count('select count(*) n from refund_requests_demo'));

  /** The requester asks for a refund through the gateway, like the agent does. */
  async function submit(opts: { username?: string; params?: Record<string, string>; key?: string; ref?: string; bodyOverrides?: Record<string, unknown> } = {}): Promise<Submitted> {
    const ref = opts.ref ?? (await h.ref(opts.username ?? 'demo-requester'));
    const body = refundBody({ ...(opts.key ? { idempotency_key: opts.key } : {}), ...(opts.bodyOverrides ?? {}) }, opts.params);
    const r = await h.post(body, { ref });
    const task = r.json?.request_id ? await taskOf(r.json.request_id) : undefined;
    return { requestId: r.json?.request_id, key: body.idempotency_key as string, taskId: task?.id ?? '', digest: task ? Buffer.from(task.request_digest).toString('hex') : '', ref, body: r.json, status: r.status };
  }

  async function decide(taskId: string, who: string, body: Record<string, unknown>) {
    const { cookie, csrf } = await login(who);
    const res = await h.app.inject({
      method: 'POST', url: `/api/v1/approval-tasks/${taskId}/decision`,
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, payload: JSON.stringify(body),
    });
    let json: any = null;
    try { json = JSON.parse(res.body); } catch { /* not JSON */ }
    return { status: res.statusCode, json, text: res.body };
  }

  /** A refund that has been submitted and approved by the Business Owner, so it is AUTHORIZED. */
  async function authorized(opts: Parameters<typeof submit>[0] = {}) {
    const s = await submit(opts);
    const d = await decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest });
    if (d.status !== 200) throw new Error(`approval failed: ${d.status} ${d.text}`);
    return { ...s, approval: await approvalOf(s.requestId) };
  }

  async function execute(requestId: string, ref: string, approvalId?: string, key: string | null = h.secrets.integrationKey) {
    const res = await h.app.inject({
      method: 'POST', url: `/gw/v1/actions/${requestId}/execute`,
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}), 'x-pgg-requester-session': ref },
      payload: JSON.stringify(approvalId ? { approval_id: approvalId } : {}),
    });
    let json: any = null;
    try { json = JSON.parse(res.body); } catch { /* not JSON */ }
    return { status: res.statusCode, json, text: res.body, headers: res.headers };
  }

  async function lookup(kind: 'id' | 'key', value: string, ref: string) {
    const res = await h.app.inject({
      method: 'GET', url: kind === 'id' ? `/gw/v1/actions/${value}/status` : `/gw/v1/actions/by-key/${value}/status`,
      headers: { authorization: `Bearer ${h.secrets.integrationKey}`, 'x-pgg-requester-session': ref },
    });
    let json: any = null;
    try { json = JSON.parse(res.body); } catch { /* not JSON */ }
    return { status: res.statusCode, json, text: res.body };
  }

  /**
   * Stands in for an S3 governance mutation: takes the EXCLUSIVE governance lock (as T_govern does) and runs the statements
   * as the database owner, with triggers bypassed because S3's real mutation paths do not exist yet. S2 only needs the effect.
   */
  const govern = (statements: string) => owner(`select pg_advisory_xact_lock(5201); set local session_replication_role = replica; ${statements}`);

  /** Holds a lock on a request row from a separate connection until `release()`, for real PostgreSQL contention tests. */
  async function holdRequestRow(requestId: string) {
    assertTestDatabaseName(TEST_DB_NAME);
    const c = new pg.Client({ connectionString: dbUrl('pgg_owner', TEST_DB_NAME) });
    await c.connect();
    await c.query('SET search_path TO pgg');
    await c.query('BEGIN');
    await c.query('SELECT 1 FROM action_requests WHERE id = $1 FOR UPDATE', [requestId]);
    return { release: async () => { await c.query('ROLLBACK').catch(() => {}); await c.end().catch(() => {}); } };
  }

  /** Waits (bounded) until some backend is blocked on a lock and its query matches `pattern`. */
  async function waitForLockWait(pattern: RegExp, timeoutMs = 4000): Promise<boolean> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const rows = await owner<{ query: string }>(`select query from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`);
      if (rows.some((r) => pattern.test(r.query))) return true;
      await new Promise((r) => setTimeout(r, 40));
    }
    return false;
  }

  return { api, gov, refundBody, login, taskOf, approvalOf, requestOf, refundRows, submit, decide, authorized, execute, lookup, govern, holdRequestRow, waitForLockWait, count, one, newKey: () => uuidv7().replaceAll('-', '') };
}
