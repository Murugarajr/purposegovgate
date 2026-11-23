import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { gatewayBaseUrl } from '../src/config';

describe('the Gateway address the agent calls', () => {
  it('keeps the local defaults: GATEWAY_URL as given, otherwise the local server on SERVER_PORT', () => {
    expect(gatewayBaseUrl({})).toBe('http://127.0.0.1:4000');
    expect(gatewayBaseUrl({ SERVER_PORT: '4010' })).toBe('http://127.0.0.1:4010');
    expect(gatewayBaseUrl({ GATEWAY_URL: 'http://127.0.0.1:4110' })).toBe('http://127.0.0.1:4110');
  });

  it('accepts a private-network host:port and calls it over plain HTTP', () => {
    expect(gatewayBaseUrl({ GATEWAY_HOSTPORT: 'pgg-demo-web:10000' })).toBe('http://pgg-demo-web:10000');
  });

  it('refuses GATEWAY_URL and GATEWAY_HOSTPORT together, and a malformed host:port', () => {
    expect(() => gatewayBaseUrl({ GATEWAY_URL: 'http://127.0.0.1:4000', GATEWAY_HOSTPORT: 'pgg-demo-web:10000' })).toThrow(/not both/);
    expect(() => gatewayBaseUrl({ GATEWAY_HOSTPORT: 'https://pgg-demo-web:10000' })).toThrow(/GATEWAY_HOSTPORT/);
    expect(() => gatewayBaseUrl({ GATEWAY_HOSTPORT: 'pgg-demo-web' })).toThrow(/GATEWAY_HOSTPORT/);
    expect(() => gatewayBaseUrl({ GATEWAY_HOSTPORT: '' })).toThrow(/GATEWAY_HOSTPORT is set but empty/);
  });

  it.each(['', '   '])('with GATEWAY_HOSTPORT present, a present GATEWAY_URL of %j still counts and is refused', (url) => {
    expect(() => gatewayBaseUrl({ GATEWAY_URL: url, GATEWAY_HOSTPORT: 'pgg-demo-web:10000' })).toThrow(/GATEWAY_URL or GATEWAY_HOSTPORT, not both/);
  });

  it('with GATEWAY_HOSTPORT absent, GATEWAY_URL is used exactly as given, even when empty', () => {
    expect(gatewayBaseUrl({ GATEWAY_URL: '' })).toBe('');
  });

  it('source wiring of src/index.ts (read as text, not run): the address comes from gatewayBaseUrl before listen, and the catch logs a named error and calls process.exit(1)', () => {
    // src/index.ts listens on import, so this reads its source. It shows the wiring and the order in the file; it does not run the entry point
    // and does not demonstrate the process exit.
    const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    expect(index).toContain('gatewayBaseUrl(process.env)');
    expect(index).not.toMatch(/process\.env\.GATEWAY_URL/);
    expect(index.indexOf('gatewayBaseUrl(process.env)')).toBeLessThan(index.indexOf('app.listen('));
    const catchBlock = index.slice(index.indexOf('gatewayBaseUrl(process.env)'), index.indexOf('const runtime'));
    expect(catchBlock).toMatch(/agent cannot start: \$\{\(err as Error\)\.message\}/);
    expect(catchBlock).toContain('process.exit(1)');
  });
});
