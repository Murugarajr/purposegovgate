// TEST-ONLY child process for K-03 and K-05. It runs the real intake for a hosted draft against the test database and the parent's local provider
// server, and is SIGKILLed by the parent at one named point: after the reservation committed but before anything was sent (K-03), or after the
// provider answered but before the result was recorded (K-05). Never imported by src/.
import { createDb } from '../../../src/db/pool';
import { dbUrl } from '../../../src/config/db-urls';
import { loadConfig } from '../../../src/config/env';
import { runIntake } from '../../../src/intake/intake';
import { createHttpAdapter, type ModelAdapter } from '../../../src/model/adapter';
import { TEST_DB_NAME } from '../test-target';
if (process.env.PGG_DB_NAME !== TEST_DB_NAME) throw new Error('the K-03 child only runs against the test database');
const config = loadConfig(process.env, { databaseUrl: dbUrl('pgg_app', TEST_DB_NAME) });
const db = createDb(config.databaseUrl, { max: 2 });
const real = createHttpAdapter({ baseUrl: process.env.K03_PROVIDER_URL!, model: 'demo-model', apiKey: 'child-test-key', timeoutMs: 30_000 });
const never = () => new Promise<never>(() => {});
const model: ModelAdapter = {
  kind: 'child',
  async complete(messages) {
    if (process.env.K03_POINT === 'BEFORE_DISPATCH') {
      process.stdout.write('RESERVED_BEFORE_DISPATCH\n'); // the reservation COMMIT was acknowledged; nothing has been sent
      return never();
    }
    const outcome = await real.complete(messages); // the one real HTTP call to the parent's local server
    process.stdout.write('RESPONDED_BEFORE_RECORD\n'); // the provider answered; the result has not been recorded
    return never().then(() => outcome);
  },
};
void runIntake(
  { db, config, model },
  { integration: { id: process.env.K03_INTEGRATION_ID!, agentId: process.env.K03_AGENT_ID! }, requesterRef: process.env.K03_REF!, body: JSON.parse(process.env.K03_BODY!) },
).then((r) => {
  process.stdout.write(`UNEXPECTED_RESULT ${JSON.stringify(r).slice(0, 200)}\n`);
  process.exit(3);
});
