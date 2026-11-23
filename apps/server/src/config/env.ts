import { internalBaseUrl } from '@pgg/core';
import { dbSslMode, dbUrl } from './db-urls';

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
  /** Performance runs only (task 28): a file the server appends step timings to. Null means nothing is measured. Never holds a payload or an identifier. */
  timingLog: string | null;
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
  /**
   * S4: the single provider call's timeout in MILLISECONDS (R32.7, design 6.1: default 30 s). The dispatch sweeper marks a request OUTCOME_UNKNOWN
   * after this plus a 15 s grace. Provider choice and endpoint come ONLY from here, never from request input.
   */
  modelTimeoutMs: number;
  /** Empty means the deterministic default fake provider (no network, no credentials). Only a manual live demonstration sets these. */
  modelBaseUrl: string;
  modelName: string;
  /** Server only. Used only by the model adapter, never logged, audited, exported or sent anywhere but the configured endpoint (R17.1). */
  modelApiKey: string;
}
export const DEFAULT_MODEL_TIMEOUT_MS = 30_000;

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
/** A positive whole number of milliseconds between 10 ms and 10 minutes. Unset or empty means the default. */
export function readMs(env: NodeJS.ProcessEnv, name: string, def: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
  if (!Number.isFinite(n) || n < 10 || n > 600_000) throw new Error(`${name} must be a whole number of milliseconds between 10 and 600000; got "${raw.slice(0, 20)}"`);
  return n;
}
export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<AppConfig> = {}): AppConfig {
  const nodeEnv = (env.NODE_ENV ?? 'development') as AppConfig['nodeEnv'];
  if (!['development', 'test', 'production'].includes(nodeEnv)) throw new Error(`unsupported NODE_ENV ${nodeEnv}`);
  const publicOrigins = (env.PUBLIC_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const secureCookies = nodeEnv === 'production' || env.PGG_SECURE_COOKIES === 'true';
  // DATABASE_URL, when present, must be a non-empty override. An empty or whitespace value would otherwise be selected below and handed to pg as
  // an empty connection string, which pg treats as no connection string at all. It is refused before any selection; the message carries no value.
  if (env.DATABASE_URL !== undefined && env.DATABASE_URL.trim() === '') {
    throw new Error('DATABASE_URL is set but empty; remove it to use the PGG_DB_* variables, or give a complete connection URL');
  }
  // PGG_DB_SSLMODE shapes only the URL built from PGG_DB_* variables. DATABASE_URL carries its own parameters, so setting both is refused.
  if (env.DATABASE_URL !== undefined && dbSslMode(env) !== null) {
    throw new Error('PGG_DB_SSLMODE applies to the PGG_DB_* connection only; with DATABASE_URL set, put sslmode in DATABASE_URL or unset one of them');
  }
  const cfg: AppConfig = {
    nodeEnv,
    port: Number(env.SERVER_PORT ?? 4000),
    // AGENT_URL (a full URL, the local form) or AGENT_HOSTPORT (host:port on a private network, sent as plain HTTP). With AGENT_HOSTPORT present,
    // any AGENT_URL, even an empty one, is refused; without it, AGENT_URL behaves exactly as before.
    agentUrl: internalBaseUrl(env, { urlVar: 'AGENT_URL', hostPortVar: 'AGENT_HOSTPORT', fallback: 'http://127.0.0.1:4100' }),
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
    timingLog: env.PGG_TIMING_LOG ? env.PGG_TIMING_LOG : null,
    approvalValidityMs: Math.round(readPeriod(env, 'PGG_APPROVAL_VALIDITY_MINUTES', 'minutes', DEFAULT_APPROVAL_VALIDITY_MINUTES) * 60_000),
    approvalTaskExpiryMs: Math.round(readPeriod(env, 'PGG_APPROVAL_TASK_EXPIRY_HOURS', 'hours', DEFAULT_APPROVAL_TASK_EXPIRY_HOURS) * 3_600_000),
    modelTimeoutMs: readMs(env, 'PGG_MODEL_TIMEOUT_MS', DEFAULT_MODEL_TIMEOUT_MS),
    modelBaseUrl: (env.MODEL_BASE_URL ?? '').trim(),
    modelName: (env.MODEL_NAME ?? '').trim(),
    modelApiKey: env.MODEL_API_KEY ?? '',
    ...overrides,
  };
  if (cfg.modelBaseUrl && !/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(cfg.modelBaseUrl)) {
    throw new Error('MODEL_BASE_URL must be https, or http on the loopback address');
  }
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
