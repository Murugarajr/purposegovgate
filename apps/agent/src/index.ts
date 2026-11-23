import { loadCatalog } from './catalog';
import { gatewayBaseUrl } from './config';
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

let gatewayUrl: string;
try {
  gatewayUrl = gatewayBaseUrl(process.env);
} catch (err) {
  console.error(`agent cannot start: ${(err as Error).message}.`); // names the variable, never prints a value
  process.exit(1);
}

const runtime = new AgentRuntime({
  catalog: loadCatalog(process.env.SEED_FILE),
  gateway: new GatewayClient({
    baseUrl: gatewayUrl,
    integrationKey: need('INTEGRATION_KEY', 32),
  }),
});
const app = await buildAgent({ runtime, inboundKey: need('AGENT_INBOUND_KEY', 32) });
const port = Number(process.env.AGENT_PORT ?? 4100);
const host = process.env.AGENT_HOST ?? '127.0.0.1'; // loopback unless a deployment binds a private interface
await app.listen({ port, host });
app.log.info(`SupportRefundAgent v1.0 listening on http://${host}:${port} (deterministic, no model calls)`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void app.close().then(() => process.exit(0)));
