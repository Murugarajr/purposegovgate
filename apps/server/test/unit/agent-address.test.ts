import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/env';

// AGENT_HOSTPORT: the server's address for the agent on a private network, as host:port. The local AGENT_URL form is unchanged.
const base: NodeJS.ProcessEnv = {
  NODE_ENV: 'development',
  PGG_APP_PASSWORD: 'app-pw-agent-address-BBBBBBBBBBBBBB', // check-secrets:allow deliberate fake value
  AGENT_INBOUND_KEY: 'a'.repeat(40),
  DIGEST_KEY: 'd'.repeat(40),
  SESSION_SECRET: 's'.repeat(40),
  REQUESTER_HANDLE_SECRET: 'h'.repeat(40),
  PUBLIC_ORIGINS: 'http://localhost:4000',
};

describe('the agent address in the server configuration', () => {
  it('keeps the local form: AGENT_URL as given, otherwise the loopback default', () => {
    expect(loadConfig(base).agentUrl).toBe('http://127.0.0.1:4100');
    expect(loadConfig({ ...base, AGENT_URL: 'http://127.0.0.1:4110' }).agentUrl).toBe('http://127.0.0.1:4110');
  });

  it('turns AGENT_HOSTPORT into a plain-HTTP base URL', () => {
    expect(loadConfig({ ...base, AGENT_HOSTPORT: 'pgg-demo-agent:4100' }).agentUrl).toBe('http://pgg-demo-agent:4100');
  });

  it('refuses AGENT_URL and AGENT_HOSTPORT together', () => {
    expect(() => loadConfig({ ...base, AGENT_URL: 'http://127.0.0.1:4100', AGENT_HOSTPORT: 'pgg-demo-agent:4100' })).toThrow(/AGENT_URL or AGENT_HOSTPORT, not both/);
  });

  it.each(['', '   '])('with AGENT_HOSTPORT present, a present AGENT_URL of %j still counts and is refused', (url) => {
    expect(() => loadConfig({ ...base, AGENT_URL: url, AGENT_HOSTPORT: 'pgg-demo-agent:4100' })).toThrow(/AGENT_URL or AGENT_HOSTPORT, not both/);
  });

  it('with AGENT_HOSTPORT absent, AGENT_URL is used exactly as given, even when empty (the previous behaviour)', () => {
    expect(loadConfig({ ...base, AGENT_URL: '' }).agentUrl).toBe('');
  });

  it.each(['', 'pgg-demo-agent', 'http://pgg-demo-agent:4100', 'pgg-demo-agent:4100/agent/v1', 'pgg-demo-agent:0'])('refuses the malformed AGENT_HOSTPORT "%s"', (value) => {
    expect(() => loadConfig({ ...base, AGENT_HOSTPORT: value })).toThrow(/AGENT_HOSTPORT/);
  });

  it('does not weaken the production browser-origin rule: an http origin is still refused with a valid AGENT_HOSTPORT and database TLS', () => {
    const production = { ...base, NODE_ENV: 'production', AGENT_HOSTPORT: 'pgg-demo-agent:4100', PGG_DB_SSLMODE: 'no-verify' };
    expect(() => loadConfig({ ...production, PUBLIC_ORIGINS: 'http://pgg-demo-web.onrender.com' })).toThrow(/production requires HTTPS origins/);
    const cfg = loadConfig({ ...production, PUBLIC_ORIGINS: 'https://pgg-demo-web.onrender.com' });
    expect(cfg.publicOrigins).toEqual(['https://pgg-demo-web.onrender.com']);
    expect(cfg.secureCookies).toBe(true);
    expect(cfg.cookieName).toBe('__Host-pgg_session');
    expect(cfg.agentUrl).toBe('http://pgg-demo-agent:4100');
  });
});
