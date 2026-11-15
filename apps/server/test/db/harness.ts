import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { uuidv7 } from '@pgg/core';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildServer, type AppDeps } from '../../src/app';
import { issueRequesterRef } from '../../src/auth/auth';
import { dbUrl } from '../../src/config/db-urls';
import { loadConfig, type AppConfig } from '../../src/config/env';
import { createDb, type Db } from '../../src/db/pool';
import { sha256Hex } from '../../src/security/hash';
import { TEST_DB_NAME, TEST_ENV_FILE, assertHarnessDatabaseName, assertTestDatabaseName, loadClusterEnv } from './test-target';

export const IDS = {
  ticketsDataset: '00000000-0000-4000-8000-0000000000f1',
  kbDataset: '00000000-0000-4000-8000-0000000000f2',
  hrDataset: '00000000-0000-4000-8000-0000000000f3',
  refundTool: '00000000-0000-4000-8000-000000000101',
  draftTool: '00000000-0000-4000-8000-000000000102', // the hosted drafting Tool (S4: holds the WRITE Permission and is classified HOSTED)
  publishTool: '00000000-0000-4000-8000-000000000103', // the Demonstration Outbox publication Tool (LOCAL_WRITE)
  agent: '00000000-0000-4000-8000-0000000000d1',
  integration: '00000000-0000-4000-8000-0000000000e1',
} as const;

export const PURPOSE =
  'Answer customer support questions using approved support knowledge and draft customer responses. It may request a refund only after human approval.';

/** Strings that exist only as protected fixture values. None may ever appear in a denial, audit row, timeline or log. */
export const PROTECTED_MARKERS = ['PROHIBITED-MARKER', 'RESTRICTED-MARKER', 'alex.synthetic', 'sam.synthetic', 'robin.synthetic', 'kim.synthetic'];

export interface TestSecrets {
  integrationKey: string;
  agentInboundKey: string;
  digestKey: string;
  sessionSecret: string;
  handleSecret: string;
  passwords: Record<string, string>;
  generation: string;
}

export interface Harness {
  app: FastifyInstance;
  db: Db;
  config: AppConfig;
  secrets: TestSecrets;
  generation: string;
  logs: string[];
  /** Runs SQL as the database owner. Guarded: only the pgg_test database. */
  owner: <T = unknown>(text: string, params?: unknown[]) => Promise<T[]>;
  ref: (username?: string, opts?: { generation?: string; integrationId?: string; ttlSeconds?: number }) => Promise<string>;
  body: (overrides?: Record<string, unknown>) => Record<string, unknown>;
  post: (body: unknown, opts?: PostOpts) => Promise<{ status: number; json: any; text: string; headers: Record<string, unknown> }>;
  close: () => Promise<void>;
}

export interface PostOpts {
  key?: string | null;
  ref?: string | null;
  headers?: Record<string, string>;
}

export async function startHarness(
  extra: Partial<AppDeps> = {},
  configOverrides: Partial<AppConfig> = {},
  opts: { makeDb?: (url: string) => Db; database?: string; secrets?: TestSecrets } = {},
): Promise<Harness> {
  loadClusterEnv();
  assertTestDatabaseName(process.env.PGG_DB_NAME ?? '');
  // pgg_test by default. The reset tests start a server against pgg_reset_check with the secrets and generation they seeded it with.
  const database = opts.database ?? TEST_DB_NAME;
  assertHarnessDatabaseName(database);
  const secrets = opts.secrets ?? (JSON.parse(readFileSync(TEST_ENV_FILE, 'utf8')) as TestSecrets);
  const config = loadConfig(
    {
      ...process.env,
      NODE_ENV: 'test',
      PGG_DB_NAME: database,
      AGENT_INBOUND_KEY: secrets.agentInboundKey,
      DIGEST_KEY: secrets.digestKey,
      SESSION_SECRET: secrets.sessionSecret,
      REQUESTER_HANDLE_SECRET: secrets.handleSecret,
      PUBLIC_ORIGINS: 'http://localhost:4000',
      // The tests always start from the defaults, whatever the developer's shell holds. Tests set periods through configOverrides.
      PGG_APPROVAL_VALIDITY_MINUTES: undefined,
      PGG_APPROVAL_TASK_EXPIRY_HOURS: undefined,
    },
    configOverrides,
  );
  if (!config.databaseUrl.endsWith(`/${database}`)) throw new Error('harness is not pointed at the intended test database');
  const db = opts.makeDb ? opts.makeDb(config.databaseUrl) : createDb(config.databaseUrl, { max: 30 });
  const logs: string[] = [];
  const logStream = { write: (s: string) => void logs.push(String(s)) } as unknown as NodeJS.WritableStream;
  const app = await buildServer({ config, db, logStream, ...extra });
  await app.ready();

  const owner = async <T,>(text: string, params: unknown[] = []): Promise<T[]> => {
    assertHarnessDatabaseName(database);
    const c = new pg.Client({ connectionString: dbUrl('pgg_owner', database) });
    await c.connect();
    try {
      await c.query('SET search_path TO pgg');
      return (await c.query(text, params)).rows as T[];
    } finally {
      await c.end();
    }
  };

  const ref: Harness['ref'] = async (username = 'demo-requester', opts = {}) => {
    const rows = await db.selectFrom('accounts').select('id').where('username', '=', username).execute();
    return issueRequesterRef(db, {
      accountId: rows[0]!.id,
      integrationId: opts.integrationId ?? IDS.integration,
      generation: opts.generation ?? secrets.generation,
      ttlSeconds: opts.ttlSeconds,
    });
  };

  const body: Harness['body'] = (overrides = {}) => ({
    agent_version: '1.0.0',
    action_type: 'DATA_ACCESS',
    resource_type: 'DATASET',
    resource_id: IDS.ticketsDataset,
    resource_version: '1.0',
    operation: 'READ',
    requested_fields: ['ticket_id', 'subject', 'status', 'summary'],
    declared_purpose: PURPOSE,
    environment: 'DEV',
    params: {},
    idempotency_key: uuidv7().replaceAll('-', ''),
    environment_generation: secrets.generation,
    correlation_id: randomUUID(),
    request_timestamp: new Date().toISOString(),
    ...overrides,
  });

  const post: Harness['post'] = async (b, opts = {}) => {
    const headers: Record<string, string> = { 'content-type': 'application/json', ...(opts.headers ?? {}) };
    const key = opts.key === undefined ? secrets.integrationKey : opts.key;
    if (key) headers.authorization = `Bearer ${key}`;
    if (opts.ref) headers['x-pgg-requester-session'] = opts.ref;
    const res = await app.inject({ method: 'POST', url: '/gw/v1/actions', headers, payload: JSON.stringify(b) });
    let json: any = null;
    try {
      json = JSON.parse(res.body);
    } catch {
      /* not JSON */
    }
    return { status: res.statusCode, json, text: res.body, headers: res.headers };
  };

  return {
    app, db, config, secrets, generation: secrets.generation, logs, owner, ref, body, post,
    close: async () => {
      await app.close();
      await db.destroy();
    },
  };
}

export const hashKey = sha256Hex;

/** Counts audit rows for one request (owner connection; the app role cannot be misused for verification). */
export async function auditActions(h: Harness, requestId: string): Promise<string[]> {
  const rows = await h.owner<{ action: string }>('select action from audit_events where request_id = $1 order by seq', [requestId]);
  return rows.map((r) => r.action);
}

export function expectNoProtectedData(...texts: string[]): string[] {
  return PROTECTED_MARKERS.filter((m) => texts.some((t) => t.includes(m)));
}
