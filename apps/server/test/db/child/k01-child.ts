// TEST-ONLY child process for K-01. It runs the real commit point against the test database, with a driver wrapper that
// stops before the COMMIT message is sent to PostgreSQL and then hangs. The parent test SIGKILLs it. Never imported by src/.
import { runExecute } from '../../../src/execute/execute';
import { loadConfig } from '../../../src/config/env';
import { dbUrl } from '../../../src/config/db-urls';
import { TEST_DB_NAME } from '../test-target';
import { createFaultDb } from '../faults';

if (process.env.PGG_DB_NAME !== TEST_DB_NAME) throw new Error('the K-01 child only runs against the test database');
const config = loadConfig(process.env, { databaseUrl: dbUrl('pgg_app', TEST_DB_NAME) });
const db = createFaultDb(
  config.databaseUrl,
  { kind: 'blockBeforeCommit', when: /insert into refund_requests_demo/i, onBlocked: () => process.stdout.write('BLOCKED_BEFORE_COMMIT\n') },
  { max: 2, applicationName: 'pgg-k01-child' },
);
void runExecute(
  { db, config },
  {
    integration: { id: process.env.K01_INTEGRATION_ID!, agentId: process.env.K01_AGENT_ID! },
    requesterRef: process.env.K01_REF!,
    requestId: process.env.K01_REQUEST_ID!,
  },
).then((r) => {
  process.stdout.write(`UNEXPECTED_RESULT ${JSON.stringify(r)}\n`);
  process.exit(3);
});
