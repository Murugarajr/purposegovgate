import { describe, expect, it } from 'vitest';
import { internalBaseUrl, parseHostPort } from '../src/hostport';

describe('parseHostPort', () => {
  it('accepts a hostname, a dotted hostname and an IPv4 address with a port', () => {
    expect(parseHostPort('X', 'pgg-demo-agent:4100')).toEqual({ host: 'pgg-demo-agent', port: 4100 });
    expect(parseHostPort('X', 'agent.internal.example:10000')).toEqual({ host: 'agent.internal.example', port: 10000 });
    expect(parseHostPort('X', '10.0.0.7:1')).toEqual({ host: '10.0.0.7', port: 1 });
    expect(parseHostPort('X', '  agent:65535  ')).toEqual({ host: 'agent', port: 65535 }); // surrounding whitespace only
  });

  it.each([
    ['no port', 'agent'],
    ['empty port', 'agent:'],
    ['no host', ':4100'],
    ['a scheme', 'http://agent:4100'],
    ['a path', 'agent:4100/agent/v1'],
    ['a query', 'agent:4100?x=1'],
    ['credentials', 'user@agent:4100'],
    ['inner whitespace', 'agent :4100'],
    ['port 0', 'agent:0'],
    ['port above 65535', 'agent:65536'],
    ['six-digit port', 'agent:100000'],
    ['a signed port', 'agent:+4100'],
    ['an IPv6 literal', '[::1]:4100'],
    ['a leading hyphen', '-agent:4100'],
    ['an empty label', 'agent..internal:4100'],
    ['two ports', 'agent:4100:4200'],
  ])('rejects %s', (_label, value) => {
    expect(() => parseHostPort('AGENT_HOSTPORT', value)).toThrow(/AGENT_HOSTPORT/);
  });

  it('never repeats the rejected value in the error', () => {
    const value = 'http://agent-with-a-distinctive-name:4100';
    let message = '';
    try {
      parseHostPort('GATEWAY_HOSTPORT', value);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('GATEWAY_HOSTPORT');
    expect(message).not.toContain('distinctive');
  });
});

describe('internalBaseUrl', () => {
  const opts = { urlVar: 'AGENT_URL', hostPortVar: 'AGENT_HOSTPORT', fallback: 'http://127.0.0.1:4100' };

  it('keeps the existing URL form exactly as given', () => {
    expect(internalBaseUrl({ AGENT_URL: 'http://127.0.0.1:4999' }, opts)).toBe('http://127.0.0.1:4999');
    expect(internalBaseUrl({}, opts)).toBe('http://127.0.0.1:4100');
    // An empty URL with no host:port is passed through unchanged, as it was before this option existed.
    expect(internalBaseUrl({ AGENT_URL: '' }, opts)).toBe('');
  });

  it('turns host:port into a plain-HTTP base URL', () => {
    expect(internalBaseUrl({ AGENT_HOSTPORT: 'pgg-demo-agent:4100' }, opts)).toBe('http://pgg-demo-agent:4100');
  });

  it('refuses a host:port variable that is present but empty, instead of falling back to loopback unnoticed', () => {
    expect(() => internalBaseUrl({ AGENT_HOSTPORT: '' }, opts)).toThrow(/AGENT_HOSTPORT is set but empty/);
    expect(() => internalBaseUrl({ AGENT_HOSTPORT: '  ' }, opts)).toThrow(/AGENT_HOSTPORT is set but empty/);
  });

  it('refuses both forms at once instead of choosing one', () => {
    expect(() => internalBaseUrl({ AGENT_URL: 'http://127.0.0.1:4100', AGENT_HOSTPORT: 'pgg-demo-agent:4100' }, opts)).toThrow(/AGENT_URL or AGENT_HOSTPORT, not both/);
    expect(() => internalBaseUrl({ AGENT_URL: 'http://127.0.0.1:4100', AGENT_HOSTPORT: '' }, opts)).toThrow(/not both/);
  });

  it.each([
    ['empty', ''],
    ['whitespace', '   '],
  ])('with host:port present, a present but %s URL variable still counts and is refused', (_label, url) => {
    expect(() => internalBaseUrl({ AGENT_URL: url, AGENT_HOSTPORT: 'pgg-demo-agent:4100' }, opts)).toThrow(/AGENT_URL or AGENT_HOSTPORT, not both/);
    expect(() => internalBaseUrl({ AGENT_URL: url, AGENT_HOSTPORT: '' }, opts)).toThrow(/not both/);
  });

  it('with host:port absent, a present but empty or whitespace URL variable is passed through unchanged, as before', () => {
    expect(internalBaseUrl({ AGENT_URL: '' }, opts)).toBe('');
    expect(internalBaseUrl({ AGENT_URL: '   ' }, opts)).toBe('   ');
  });

  it('refuses a malformed host:port even when a URL fallback exists', () => {
    expect(() => internalBaseUrl({ AGENT_HOSTPORT: 'http://pgg-demo-agent:4100' }, opts)).toThrow(/AGENT_HOSTPORT/);
  });
});
