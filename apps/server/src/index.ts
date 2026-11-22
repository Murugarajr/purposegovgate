import { fileURLToPath } from 'node:url';
import { loadConfig } from './config/env';
import { createDb } from './db/pool';
import { createLogger } from './logger';
import { assertReadCommitted } from './db/tx';
import { buildServer } from './app';
import { sweepDispatchOnce } from './execute/dispatch-sweeper';
import { startPeriodic, startSweeper } from './governance/sweeper';
import { startMonitor } from './monitor/worker';
import { AnotherServerRunning, claimServerSlot, startHeartbeat } from './heartbeat';
import { jobErrorFields } from './job-error';
import { uuidv7 } from '@pgg/core';

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig(process.env, { webRoot: process.env.WEB_ROOT ?? fileURLToPath(new URL('../../web/dist', import.meta.url)) });
} catch (err) {
  // A missing or weak secret stops startup. The message names the variable and never prints a value.
  console.error(`server cannot start: ${(err as Error).message}. See .env.example, or run \`npm run gen:secrets\`.`);
  process.exit(1);
}
// The same redacting logger carries the evidence if a rejected audit-modification attempt could not be recorded (R16.2).
const db = createDb(config.databaseUrl, { logger: createLogger('info') });
await assertReadCommitted(db); // governed transactions must run at READ COMMITTED (design 3.2.2)
// Process heartbeat (task 27.1, design 8.7): one live server per database unless the environment is in MAINTENANCE. The row is removed on a clean stop so a restart is not refused.
const instanceId = uuidv7();
try {
  await claimServerSlot(db, instanceId);
} catch (err) {
  console.error(`server cannot start: ${err instanceof AnotherServerRunning ? err.message : (err as Error).message}`);
  process.exit(1); // the connection pool ends with the process; nothing else has started
}
const app = await buildServer({ config, db });
const heartbeat = startHeartbeat(db, instanceId, { onError: (err) => app.log.error(jobErrorFields(err), 'heartbeat write failed; it will run again') });
const host = process.env.SERVER_HOST ?? '127.0.0.1';
await app.listen({ port: config.port, host });
// The expiry sweeper (task 14.4): every 15 s, shared L1, a bounded batch with SKIP LOCKED. Production bootstrap only: tests call sweepOnce.
const sweeper = startSweeper({ db }, { intervalMs: 15_000, onError: (err) => app.log.error(jobErrorFields(err), 'expiry sweep failed; it will run again') });
// The dispatch sweeper (task 18.1): every 10 s it marks a request that stayed DISPATCHED past model_timeout + 15 s as OUTCOME_UNKNOWN. It never
// calls a provider and never redispatches. Started here, in the production bootstrap, with no callback needed for it to do its work.
const dispatchSweeper = startPeriodic(() => sweepDispatchOnce({ db, modelTimeoutMs: config.modelTimeoutMs }), {
  intervalMs: 10_000,
  onError: (err) => app.log.error(jobErrorFields(err), 'dispatch sweep failed; it will run again'),
});
// The monitor (task 22.1): every 5 s it ingests recorded facts and evaluates the eight Monitoring Checks. It only reads recorded facts and writes Alerts (design 7.4); it
// changes no governance state. Started here, in the production bootstrap, with no callback needed for it to do its work.
const monitor = startMonitor({ db }, { intervalMs: 5000, onError: (err) => app.log.error(jobErrorFields(err), 'monitor scan failed; it will run again') });
app.log.info(`PurposeGovGate server listening on http://${host}:${config.port} (${config.nodeEnv})`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await sweeper.stop(); // lets a sweep that is running finish whole, and starts no further one
    await dispatchSweeper.stop();
    await monitor.stop();
    await app.close();
    await heartbeat.stop(); // removes this process's own heartbeat row
    await db.destroy();
    process.exit(0);
  });
}
