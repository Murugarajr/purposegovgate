import { dbUrl } from './db-urls';

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  agentUrl: string;
  agentInboundKey: string;
  publicOrigins: string[];
  digestKey: string;
  digestKeyId: string;
  sessionSecret: string;
  /** Keys the requester handle on the server-to-agent hop. Server only; never an integration credential. */
  handleSecret: string;
  databaseUrl: string;
  /** Production-style cookies: __Host- prefix, Secure. Only local development may turn this off (design 2.5). */
  secureCookies: boolean;
  cookieName: string;
  webRoot: string | null;
}

export const DIGEST_KEY_ID = 'dk-1';

const need = (env: NodeJS.ProcessEnv, name: string, minLength = 1): string => {
  const v = env[name];
  if (!v || v.length < minLength) throw new Error(`${name} is required (at least ${minLength} characters)`);
  return v;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<AppConfig> = {}): AppConfig {
  const nodeEnv = (env.NODE_ENV ?? 'development') as AppConfig['nodeEnv'];
  if (!['development', 'test', 'production'].includes(nodeEnv)) throw new Error(`unsupported NODE_ENV ${nodeEnv}`);
  const publicOrigins = (env.PUBLIC_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const secureCookies = nodeEnv === 'production' || env.PGG_SECURE_COOKIES === 'true';
  const cfg: AppConfig = {
    nodeEnv,
    port: Number(env.SERVER_PORT ?? 4000),
    agentUrl: env.AGENT_URL ?? 'http://127.0.0.1:4100',
    agentInboundKey: need(env, 'AGENT_INBOUND_KEY', 32),
    publicOrigins,
    digestKey: need(env, 'DIGEST_KEY', 32),
    digestKeyId: DIGEST_KEY_ID,
    sessionSecret: need(env, 'SESSION_SECRET', 32),
    handleSecret: need(env, 'REQUESTER_HANDLE_SECRET', 32),
    databaseUrl: env.DATABASE_URL ?? dbUrl('pgg_app', env.PGG_DB_NAME ?? 'pgg_dev', env),
    secureCookies,
    cookieName: secureCookies ? '__Host-pgg_session' : 'pgg_session',
    webRoot: env.WEB_ROOT ?? null,
    ...overrides,
  };
  if (publicOrigins.length === 0 && !overrides.publicOrigins) throw new Error('PUBLIC_ORIGINS is required');
  if (cfg.nodeEnv === 'production') {
    // R9.9: outside a local development machine every origin must be HTTPS.
    const insecure = cfg.publicOrigins.filter((o) => !o.startsWith('https://'));
    if (insecure.length) throw new Error('production requires HTTPS origins in PUBLIC_ORIGINS');
    if (!cfg.secureCookies) throw new Error('production requires secure cookies');
  }
  return cfg;
}
