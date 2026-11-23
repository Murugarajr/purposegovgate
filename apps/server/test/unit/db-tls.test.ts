import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DB_SSLMODES, dbSslMode, dbUrl } from '../../src/config/db-urls';
import { loadConfig } from '../../src/config/env';

// PGG_DB_SSLMODE: opt-in TLS for the connections built from PGG_DB_* variables. These tests read the configuration the pinned pg driver derives
// from the URL (pg.Client parses it in its constructor and opens no connection), so no database is needed and no credential leaves the process.
const APP = 'app-pw-TLS-test-BBBBBBBBBBBBBBBBBBBB'; // check-secrets:allow deliberate fake value
const OWNER = 'owner-pw-TLS-test-AAAAAAAAAAAAAAAAAA'; // check-secrets:allow deliberate fake value
const OPER = 'oper-pw-TLS-test-CCCCCCCCCCCCCCCCCCC'; // check-secrets:allow deliberate fake value
const base: NodeJS.ProcessEnv = {
  NODE_ENV: 'development',
  PGG_DB_HOST: '127.0.0.1',
  PGG_DB_PORT: '55432',
  PGG_DB_NAME: 'pgg_dev',
  PGG_APP_PASSWORD: APP,
  PGG_OWNER_PASSWORD: OWNER,
  PGG_OPERATOR_DB_PASSWORD: OPER,
  AGENT_INBOUND_KEY: 'a'.repeat(40),
  DIGEST_KEY: 'd'.repeat(40),
  SESSION_SECRET: 's'.repeat(40),
  REQUESTER_HANDLE_SECRET: 'h'.repeat(40),
  PUBLIC_ORIGINS: 'http://localhost:4000',
};
/** The TLS options the pinned pg driver would use for this URL. */
const sslOf = (url: string): unknown => (new pg.Client({ connectionString: url }) as unknown as { connectionParameters: { ssl: unknown } }).connectionParameters.ssl;

// pg falls back to the libpq variable PGSSLMODE when the URL says nothing; keep it out so the unset case is measured, not inherited.
let savedPgSslMode: string | undefined;
beforeEach(() => {
  savedPgSslMode = process.env.PGSSLMODE;
  delete process.env.PGSSLMODE;
});
afterEach(() => {
  if (savedPgSslMode === undefined) delete process.env.PGSSLMODE;
  else process.env.PGSSLMODE = savedPgSslMode;
});

describe('PGG_DB_SSLMODE: unset keeps the local connection exactly as it was', () => {
  it('adds no parameter: the URL is byte-identical to the previous format, and pg uses no TLS', () => {
    for (const env of [base, { ...base, PGG_DB_SSLMODE: '' }, { ...base, PGG_DB_SSLMODE: '   ' }]) {
      const url = dbUrl('pgg_app', 'pgg_dev', env);
      expect(url).toBe(`postgres://pgg_app:${encodeURIComponent(APP)}@127.0.0.1:55432/pgg_dev`);
      expect(new URL(url).search).toBe('');
      expect(sslOf(url)).toBeFalsy();
    }
    expect(dbSslMode(base)).toBeNull();
  });
});

describe('PGG_DB_SSLMODE: the accepted values and what the driver does with each', () => {
  it('lists exactly three accepted values', () => {
    expect([...DB_SSLMODES]).toEqual(['disable', 'no-verify', 'verify-full']);
  });

  it('no-verify encrypts but does not authenticate the server (rejectUnauthorized is false)', () => {
    const url = dbUrl('pgg_app', 'pgg_demo', { ...base, PGG_DB_SSLMODE: 'no-verify' });
    expect(new URL(url).searchParams.get('sslmode')).toBe('no-verify');
    expect(sslOf(url)).toEqual({ rejectUnauthorized: false });
  });

  it('verify-full encrypts and checks the certificate (TLS on, rejectUnauthorized not turned off)', () => {
    const ssl = sslOf(dbUrl('pgg_app', 'pgg_demo', { ...base, PGG_DB_SSLMODE: 'verify-full' }));
    expect(typeof ssl).toBe('object');
    expect(ssl).not.toBeNull();
    expect((ssl as { rejectUnauthorized?: boolean }).rejectUnauthorized).not.toBe(false);
  });

  it('disable turns TLS off explicitly', () => {
    expect(sslOf(dbUrl('pgg_app', 'pgg_demo', { ...base, PGG_DB_SSLMODE: 'disable' }))).toBe(false);
  });

  it('applies to every role (application, owner, operator), so migrations and the operator build their URLs the same way as the server', () => {
    for (const [role, password] of [['pgg_app', APP], ['pgg_owner', OWNER], ['pgg_operator', OPER]] as const) {
      const u = new URL(dbUrl(role, 'pgg_demo', { ...base, PGG_DB_SSLMODE: 'no-verify' }));
      expect(u.username, role).toBe(role);
      expect(decodeURIComponent(u.password), role).toBe(password); // each role keeps its own credential
      expect(u.searchParams.get('sslmode'), role).toBe('no-verify');
      expect(sslOf(u.toString()), role).toEqual({ rejectUnauthorized: false });
    }
  });

  it('the server configuration carries it into its application connection, still as pgg_app', () => {
    const cfg = loadConfig({ ...base, PGG_DB_SSLMODE: 'no-verify' });
    const u = new URL(cfg.databaseUrl);
    expect(u.username).toBe('pgg_app');
    expect(u.searchParams.get('sslmode')).toBe('no-verify');
    expect(cfg.databaseUrl).not.toContain(OWNER);
  });
});

describe('PGG_DB_SSLMODE: invalid or conflicting input stops startup without printing a credential', () => {
  it.each(['require', 'prefer', 'allow', 'verify-ca'])('refuses the libpq mode %s, whose meaning this driver does not give it', (mode) => {
    expect(() => dbUrl('pgg_app', 'pgg_dev', { ...base, PGG_DB_SSLMODE: mode })).toThrow(/not accepted/);
  });

  it.each(['true', 'yes', 'NO-VERIFY', 'verify_full', 'no-verify;x'])('refuses the unknown value %s', (mode) => {
    let message = '';
    try {
      dbUrl('pgg_app', 'pgg_dev', { ...base, PGG_DB_SSLMODE: mode });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/PGG_DB_SSLMODE must be disable, no-verify or verify-full/);
    expect(message).not.toContain(APP);
  });

  it('the server refuses PGG_DB_SSLMODE together with DATABASE_URL instead of ignoring one of them', () => {
    const DATABASE_URL = `postgres://pgg_app:${encodeURIComponent(APP)}@db.internal.invalid:5432/pgg_demo`; // fake host and value
    let message = '';
    try {
      loadConfig({ ...base, DATABASE_URL, PGG_DB_SSLMODE: 'no-verify' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/PGG_DB_SSLMODE applies to the PGG_DB_\* connection only/);
    expect(message).not.toContain(APP);
    // DATABASE_URL alone behaves as before.
    expect(loadConfig({ ...base, DATABASE_URL }).databaseUrl).toBe(DATABASE_URL);
  });

  it('an invalid value is reported even when the role password is missing', () => {
    expect(() => dbUrl('pgg_app', 'pgg_dev', { ...base, PGG_APP_PASSWORD: undefined, PGG_DB_SSLMODE: 'require' })).toThrow(/PGG_DB_SSLMODE/);
  });
});
