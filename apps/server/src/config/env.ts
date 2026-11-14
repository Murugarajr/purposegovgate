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
  /**
   * R12.10: how long an approval stays valid, in MILLISECONDS here (the variable is in minutes). Counted from the APPROVE
   * transaction's server time and stored on the approval row, so changing it later never rewrites an existing approval.
   */
  approvalValidityMs: number;
  /**
   * R12.9: how long an approval task stays open, in MILLISECONDS here (the variable is in hours). Counted from the server time of the
   * transaction that created the task and stored on the task row, so changing it later never rewrites an existing task.
   */
  approvalTaskExpiryMs: number;
}

export const DEFAULT_APPROVAL_VALIDITY_MINUTES = 60;
export const DEFAULT_APPROVAL_TASK_EXPIRY_HOURS = 24;
/** Upper bound (10 years) so a typing mistake cannot overflow a date or silently mean "never". */
export const MAX_APPROVAL_PERIOD_HOURS = 24 * 365 * 10;
export const DIGEST_KEY_ID = 'dk-1';

const need = (env: NodeJS.ProcessEnv, name: string, minLength = 1): string => {
  const v = env[name];
  if (!v || v.length < minLength) throw new Error(`${name} is required (at least ${minLength} characters)`);
  return v;
};

/**
 * Reads one period from the environment. Unset or empty means the default. Anything else must be a plain positive decimal number
 * (no sign, no exponent, no unit suffix, no hex) that is finite and not above the 10 year bound. Invalid values stop startup.
 */
export function readPeriod(env: NodeJS.ProcessEnv, name: string, unit: 'minutes' | 'hours', def: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const text = raw.trim();
  const max = unit === 'minutes' ? MAX_APPROVAL_PERIOD_HOURS * 60 : MAX_APPROVAL_PERIOD_HOURS;
  const n = /^\d+(\.\d+)?$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isFinite(n) || n <= 0 || n > max) {
    throw new Error(`${name} must be a positive number of ${unit} (greater than 0 and at most ${max}), for example ${def}; got "${text.slice(0, 40)}"`);
  }
  return n;
}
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
    approvalValidityMs: Math.round(readPeriod(env, 'PGG_APPROVAL_VALIDITY_MINUTES', 'minutes', DEFAULT_APPROVAL_VALIDITY_MINUTES) * 60_000),
    approvalTaskExpiryMs: Math.round(readPeriod(env, 'PGG_APPROVAL_TASK_EXPIRY_HOURS', 'hours', DEFAULT_APPROVAL_TASK_EXPIRY_HOURS) * 3_600_000),
    ...overrides,
  };
  for (const [name, v] of [['approvalValidityMs', cfg.approvalValidityMs], ['approvalTaskExpiryMs', cfg.approvalTaskExpiryMs]] as const) {
    if (!Number.isFinite(v) || v <= 0 || v > MAX_APPROVAL_PERIOD_HOURS * 3_600_000) throw new Error(`${name} must be a positive finite number of milliseconds`);
  }
  if (publicOrigins.length === 0 && !overrides.publicOrigins) throw new Error('PUBLIC_ORIGINS is required');
  if (cfg.nodeEnv === 'production') {
    // R9.9: outside a local development machine every origin must be HTTPS.
    const insecure = cfg.publicOrigins.filter((o) => !o.startsWith('https://'));
    if (insecure.length) throw new Error('production requires HTTPS origins in PUBLIC_ORIGINS');
    if (!cfg.secureCookies) throw new Error('production requires secure cookies');
  }
  return cfg;
}
