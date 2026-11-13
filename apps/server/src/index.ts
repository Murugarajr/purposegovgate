import { fileURLToPath } from 'node:url';
import { loadConfig } from './config/env';
import { createDb } from './db/pool';
import { createLogger } from './logger';
import { assertReadCommitted } from './db/tx';
import { buildServer } from './app';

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
const app = await buildServer({ config, db });
const host = process.env.SERVER_HOST ?? '127.0.0.1';
await app.listen({ port: config.port, host });
app.log.info(`PurposeGovGate server listening on http://${host}:${config.port} (${config.nodeEnv})`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    await db.destroy();
    process.exit(0);
  });
}
