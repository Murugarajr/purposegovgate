import { fileURLToPath } from 'node:url';
import { loadConfig } from './config/env';
import { createDb } from './db/pool';
import { assertReadCommitted } from './db/tx';
import { buildServer } from './app';

const config = loadConfig(process.env, {
  webRoot: process.env.WEB_ROOT ?? fileURLToPath(new URL('../../web/dist', import.meta.url)),
});
const db = createDb(config.databaseUrl);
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
