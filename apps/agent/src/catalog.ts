import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** What the agent needs to know about its own registration. It comes from the synthetic seed file, never from a database. */
export interface Catalog {
  agentVersion: string;
  approvedPurpose: string;
  environment: 'DEV' | 'STAGING' | 'PRODUCTION';
  datasets: Record<string, { id: string; version: string }>;
  tools: Record<string, { id: string; version: string; operation: string }>;
}

export const DEFAULT_SEED_PATH = fileURLToPath(new URL('../../../config/governance.seed.json', import.meta.url));

export function loadCatalog(path: string = DEFAULT_SEED_PATH): Catalog {
  const seed = JSON.parse(readFileSync(path, 'utf8')) as {
    agents: { version: string; approved_purpose: string; environment: Catalog['environment'] }[];
    datasets: { id: string; name: string; version: string }[];
    tools: { id: string; name: string; version: string; operation: string }[];
  };
  const agent = seed.agents[0];
  if (!agent) throw new Error('seed file has no agent');
  return {
    agentVersion: agent.version,
    approvedPurpose: agent.approved_purpose,
    environment: agent.environment,
    datasets: Object.fromEntries(seed.datasets.map((d) => [d.name, { id: d.id, version: d.version }])),
    tools: Object.fromEntries(seed.tools.map((t) => [t.name, { id: t.id, version: t.version, operation: t.operation }])),
  };
}
