import { describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { loadConfig } from '../../src/config/env';

// Distinct fake values so any mix-up between roles is visible. None of these is a real credential.
const OWNER = 'owner-pw-AAAAAAAAAAAAAAAAAAAAAAAA'; // check-secrets:allow deliberate fake value
const APP = 'app-pw-BBBBBBBBBBBBBBBBBBBBBBBBBB'; // check-secrets:allow deliberate fake value
const OPER = 'oper-pw-CCCCCCCCCCCCCCCCCCCCCCCCC'; // check-secrets:allow deliberate fake value
const base: NodeJS.ProcessEnv = {
  NODE_ENV: 'development',
  PGG_DB_HOST: '127.0.0.1',
  PGG_DB_PORT: '55432',
  PGG_DB_NAME: 'pgg_dev',
  PGG_OWNER_PASSWORD: OWNER,
  PGG_APP_PASSWORD: APP,
  PGG_OPERATOR_DB_PASSWORD: OPER,
  AGENT_INBOUND_KEY: 'a'.repeat(40),
  DIGEST_KEY: 'd'.repeat(40),
  SESSION_SECRET: 's'.repeat(40),
  REQUESTER_HANDLE_SECRET: 'h'.repeat(40),
  PUBLIC_ORIGINS: 'http://localhost:4000',
};

describe('env.config: separate credentials per database role', () => {
  it('builds each role URL from that role\'s own variable and never from another role\'s', () => {
    const url = (role: 'pgg_owner' | 'pgg_app' | 'pgg_operator') => new URL(dbUrl(role, 'pgg_dev', base));
    expect(url('pgg_app')).toMatchObject({ username: 'pgg_app', password: APP, port: '55432', pathname: '/pgg_dev' });
    expect(url('pgg_operator')).toMatchObject({ username: 'pgg_operator', password: OPER });
    expect(url('pgg_owner')).toMatchObject({ username: 'pgg_owner', password: OWNER });
    expect(new Set([APP, OPER, OWNER]).size).toBe(3);
  });

  it('the server connects as the application role only: its URL holds no operator or owner credential', () => {
    const cfg = loadConfig(base);
    const u = new URL(cfg.databaseUrl);
    expect(u.username).toBe('pgg_app');
    expect(cfg.databaseUrl).not.toContain(OPER);
    expect(cfg.databaseUrl).not.toContain(OWNER);
    expect(JSON.stringify(cfg)).not.toContain(OPER);
    expect(JSON.stringify(cfg)).not.toContain(OWNER);
  });

  it('a missing role password names that variable, and never prints another credential', () => {
    for (const [role, name] of [['pgg_app', 'PGG_APP_PASSWORD'], ['pgg_operator', 'PGG_OPERATOR_DB_PASSWORD'], ['pgg_owner', 'PGG_OWNER_PASSWORD']] as const) {
      const env = { ...base, [name]: undefined };
      let message = '';
      try {
        dbUrl(role, 'pgg_dev', env);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message, role).toContain(name);
      for (const pw of [APP, OPER, OWNER]) expect(message).not.toContain(pw);
    }
  });

  it('a missing operator password does not fall back to the application password', () => {
    expect(() => dbUrl('pgg_operator', 'pgg_dev', { ...base, PGG_OPERATOR_DB_PASSWORD: undefined })).toThrow(/PGG_OPERATOR_DB_PASSWORD/);
  });
});

describe('env.config: required secrets fail clearly', () => {
  it.each(['AGENT_INBOUND_KEY', 'DIGEST_KEY', 'SESSION_SECRET', 'REQUESTER_HANDLE_SECRET'])('missing %s stops startup and names the variable', (name) => {
    expect(() => loadConfig({ ...base, [name]: undefined })).toThrow(new RegExp(name));
  });

  it.each(['AGENT_INBOUND_KEY', 'DIGEST_KEY', 'SESSION_SECRET', 'REQUESTER_HANDLE_SECRET'])('a short %s is rejected without echoing the value', (name) => {
    const short = 'too-short-value';
    let message = '';
    try {
      loadConfig({ ...base, [name]: short });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain(name);
    expect(message).not.toContain(short);
  });

  it('a missing application password stops startup and names PGG_APP_PASSWORD', () => {
    expect(() => loadConfig({ ...base, PGG_APP_PASSWORD: undefined })).toThrow(/PGG_APP_PASSWORD/);
  });

  it('missing PUBLIC_ORIGINS stops startup', () => {
    expect(() => loadConfig({ ...base, PUBLIC_ORIGINS: undefined })).toThrow(/PUBLIC_ORIGINS/);
  });

  it('DATABASE_URL, when set, overrides only the application connection', () => {
    const cfg = loadConfig({ ...base, DATABASE_URL: 'postgres://pgg_app:x@127.0.0.1:55432/other_dev' });
    expect(cfg.databaseUrl).toContain('/other_dev');
    expect(() => dbUrl('pgg_operator', 'pgg_dev', { ...base, DATABASE_URL: 'postgres://pgg_app:x@127.0.0.1:55432/other_dev' })).not.toThrow();
    expect(new URL(dbUrl('pgg_operator', 'pgg_dev', { ...base, DATABASE_URL: 'postgres://x' })).username).toBe('pgg_operator');
  });
});
