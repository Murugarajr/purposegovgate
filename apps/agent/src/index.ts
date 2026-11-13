import { loadCatalog } from './catalog';
import { GatewayClient } from './gateway-client';
import { AgentRuntime } from './runtime';
import { buildAgent } from './server';

const need = (name: string, min = 1): string => {
  const v = process.env[name];
  if (!v || v.length < min) {
    console.error(`agent cannot start: ${name} is required (at least ${min} characters). See .env.example, or run \`npm run gen:secrets\`.`);
    process.exit(1);
  }
  return v;
};

const runtime = new AgentRuntime({
  catalog: loadCatalog(process.env.SEED_FILE),
  gateway: new GatewayClient({
    baseUrl: process.env.GATEWAY_URL ?? `http://127.0.0.1:${process.env.SERVER_PORT ?? '4000'}`,
    integrationKey: need('INTEGRATION_KEY', 32),
  }),
});
const app = await buildAgent({ runtime, inboundKey: need('AGENT_INBOUND_KEY', 32) });
const port = Number(process.env.AGENT_PORT ?? 4100);
await app.listen({ port, host: process.env.AGENT_HOST ?? '127.0.0.1' }); // local only
app.log.info(`SupportRefundAgent v1.0 listening on http://127.0.0.1:${port} (deterministic, no model calls)`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void app.close().then(() => process.exit(0)));
