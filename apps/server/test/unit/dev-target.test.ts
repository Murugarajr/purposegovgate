import { describe, expect, it } from 'vitest';
import { assertIsolatedDevTarget } from '../../src/config/db-urls';

const ok: NodeJS.ProcessEnv = { PGG_DB_HOST: '127.0.0.1', PGG_DB_PORT: '55432', PGG_DB_NAME: 'pgg_dev' };

describe('the dev reset target guard', () => {
  it('accepts exactly 127.0.0.1:55432/pgg_dev, including when the settings are simply absent', () => {
    expect(() => assertIsolatedDevTarget(ok)).not.toThrow();
    expect(() => assertIsolatedDevTarget({})).not.toThrow();
  });

  it.each([
    ['another database', { PGG_DB_NAME: 'pgg_test' }],
    ['a production-looking database', { PGG_DB_NAME: 'pgg_prod' }],
    ['another port (a system PostgreSQL)', { PGG_DB_PORT: '5432' }],
    ['another host', { PGG_DB_HOST: 'db.example.test' }],
    ['localhost instead of the loopback address', { PGG_DB_HOST: 'localhost' }],
  ])('refuses %s', (_name, override) => {
    expect(() => assertIsolatedDevTarget({ ...ok, ...override })).toThrow(/refusing to reset/);
  });

  it('refuses an inherited DATABASE_URL that points anywhere else, and one that is malformed', () => {
    expect(() => assertIsolatedDevTarget({ ...ok, DATABASE_URL: 'postgres://u:p@db.example.test:5432/pgg_dev' })).toThrow(/DATABASE_URL resolves to/);
    expect(() => assertIsolatedDevTarget({ ...ok, DATABASE_URL: 'postgres://u:p@127.0.0.1:55432/pgg_test' })).toThrow(/DATABASE_URL resolves to/);
    expect(() => assertIsolatedDevTarget({ ...ok, DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/pgg_dev' })).toThrow(/DATABASE_URL resolves to/);
    expect(() => assertIsolatedDevTarget({ ...ok, DATABASE_URL: 'not a url' })).toThrow(/not a valid URL/);
  });

  it('allows a DATABASE_URL only when it names the very same target, and never echoes a password', () => {
    expect(() => assertIsolatedDevTarget({ ...ok, DATABASE_URL: 'postgres://pgg_app:secretpw@127.0.0.1:55432/pgg_dev' })).not.toThrow();
    try {
      assertIsolatedDevTarget({ ...ok, DATABASE_URL: 'postgres://pgg_app:secretpw@evil.test:55432/pgg_dev' });
    } catch (e) {
      expect((e as Error).message).not.toContain('secretpw');
    }
  });
});
