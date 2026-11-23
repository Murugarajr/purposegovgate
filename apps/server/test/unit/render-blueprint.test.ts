import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { gatewayBaseUrl } from '../../../agent/src/config';
import { loadConfig } from '../../src/config/env';
import { parseYamlSubset, type YamlValue } from './yaml-subset';

// render.yaml (the Render Blueprint) checked inside this repository only: the file is read with the strict subset parser in ./yaml-subset.ts,
// the declared configuration is asserted, and stand-in values are fed to the real configuration loaders of the server and the agent. This is not
// Render's Blueprint validation. The reference forms used (`fromDatabase` host/port/database, `fromService` hostport and envVarKey) are
// Render's documented syntax; the VALUES Render resolves for them in a real deployment are not verified here: the internal host name, the port a
// `hostport` carries, whether a reference is filled before the web service has been healthy, and whether `envVarKey` shares the generated value.
// Nor is any platform behaviour (deploy order with a disk, the effect of an empty allow list, how a Docker command is run). See
// docs/RENDER-IMPLEMENTATION-PLAN.md.
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const text = readFileSync(path.join(ROOT, 'render.yaml'), 'utf8');

type Obj = { [key: string]: YamlValue };
const isObj = (v: YamlValue | undefined): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: YamlValue | undefined, what: string): Obj => {
  if (!isObj(v)) throw new Error(`${what} is not a mapping`);
  return v;
};
const list = (v: YamlValue | undefined, what: string): YamlValue[] => {
  if (!Array.isArray(v)) throw new Error(`${what} is not a list`);
  return v;
};

const doc = obj(parseYamlSubset(text), 'the document');
const databases = list(doc.databases, 'databases').map((d, i) => obj(d, `databases[${i}]`));
const services = list(doc.services, 'services').map((s, i) => obj(s, `services[${i}]`));
const byType = (type: string) => services.filter((s) => s.type === type);
const web = byType('web')[0]!;
const agent = byType('pserv')[0]!;
const envVars = (s: Obj) => list(s.envVars, `${String(s.name)}.envVars`).map((e, i) => obj(e, `${String(s.name)}.envVars[${i}]`));
const envOf = (s: Obj) => new Map(envVars(s).map((e) => [String(e.key), e]));

/** The forms an envVars entry may take, exactly one each. */
type Source = 'value' | 'sync-false' | 'generated' | 'fromDatabase' | 'fromService';
function sourceOf(e: Obj): Source {
  const keys = Object.keys(e).filter((k) => k !== 'key').sort().join(',');
  if (keys === 'value') return 'value';
  if (keys === 'sync' && e.sync === false) return 'sync-false';
  if (keys === 'generateValue' && e.generateValue === true) return 'generated';
  if (keys === 'fromDatabase') return 'fromDatabase';
  if (keys === 'fromService') return 'fromService';
  throw new Error(`env var ${String(e.key)} has an unexpected form: ${keys}`);
}

/** The variables the platform would give a service, with fake stand-ins for what only Render can resolve or generate. Nothing here is a real value. */
function syntheticEnv(s: Obj, overrides: Record<string, string> = {}): Record<string, string> {
  const fakeFromDatabase: Record<string, string> = { host: 'dpg-fake-internal-host', port: '5432', database: 'pgg_demo' };
  const fakeHostport: Record<string, string> = { [String(web.name)]: `${String(web.name)}:10000`, [String(agent.name)]: `${String(agent.name)}:4100` };
  const out: Record<string, string> = {};
  for (const e of envVars(s)) {
    const key = String(e.key);
    switch (sourceOf(e)) {
      case 'value': out[key] = String(e.value); break;
      case 'sync-false': case 'generated': out[key] = `fake-${key.toLowerCase()}-`.padEnd(48, 'x'); break;
      case 'fromDatabase': out[key] = fakeFromDatabase[String(obj(e.fromDatabase, key).property)]!; break;
      case 'fromService': {
        const ref = obj(e.fromService, key);
        out[key] = ref.envVarKey !== undefined ? `fake-${String(ref.envVarKey).toLowerCase()}-`.padEnd(48, 'x') : fakeHostport[String(ref.name)]!;
        break;
      }
    }
  }
  return { ...out, ...overrides };
}

const SECRET_NAME = /PASSWORD|SECRET|TOKEN|_KEY$|CREDENTIAL/;
const NEVER_ON_RUNTIME = ['DATABASE_URL', 'PGG_OWNER_PASSWORD', 'PGG_OPERATOR_DB_PASSWORD', 'PGG_OPERATOR_ID', 'PGG_RESET_ALLOWED_DATABASES', 'MODEL_BASE_URL', 'MODEL_NAME', 'MODEL_API_KEY', 'PGG_SECURE_COOKIES', 'PGSSLMODE', 'PGPASSWORD', 'PGUSER'];

describe('render.yaml: the parser it relies on', () => {
  it('refuses forms outside its subset instead of guessing their meaning', () => {
    for (const bad of ['a: off\n', 'a: yes\n', 'a: ~\n', 'a: &x 1\n', 'a: {b: 1}\n', 'a: 1\na: 2\n', 'a: 0.5\n', 'a:\n', "a: 'x'\n", 'a:\n\tb: 1\n', '---\na: 1\n', 'a: |\n  x\n']) {
      expect(() => parseYamlSubset(bad), JSON.stringify(bad)).toThrow(/render\.yaml line/);
    }
  });
  it('parses the forms the Blueprint uses', () => {
    expect(parseYamlSubset('a:\n  - k: "off" # c\n    n: 1\n  - x\nb: []\nc: 0.0.0.0\n')).toEqual({ a: [{ k: 'off', n: 1 }, 'x'], b: [], c: '0.0.0.0' });
  });
});

describe('render.yaml: resources, region and plans', () => {
  it('declares exactly one database and exactly two services (a public web service and a private agent), and nothing else', () => {
    expect(Object.keys(doc).sort()).toEqual(['databases', 'services']);
    expect(databases).toHaveLength(1);
    expect(services.map((s) => `${String(s.type)}:${String(s.name)}`)).toEqual(['web:pgg-demo-web', 'pserv:pgg-demo-agent']);
  });

  it('declares one region for every resource (same region and workspace is Render\'s documented condition for a shared private network)', () => {
    const regions = new Set([...databases, ...services].map((r) => r.region));
    expect([...regions]).toEqual(['frankfurt']);
  });

  it('uses the smallest paid plans (no free instance: the server runs timers and a free web service cannot receive private traffic)', () => {
    for (const s of services) expect(s.plan, String(s.name)).toBe('0.5c-512mb');
    expect(databases[0]!.plan).toBe('0.1c-256mb');
  });

  it('turns automatic deploys off on both services (the string "off"; a bare off would be a boolean in YAML 1.1)', () => {
    for (const s of services) {
      expect(s.autoDeployTrigger, String(s.name)).toBe('off');
      expect(s.autoDeploy, String(s.name)).toBeUndefined();
    }
  });

  it('runs no pre-deploy command and builds both services from the repository Dockerfile', () => {
    for (const s of services) {
      expect(s.preDeployCommand, String(s.name)).toBeUndefined();
      expect(s.buildCommand, String(s.name)).toBeUndefined();
      expect(s.startCommand, String(s.name)).toBeUndefined();
      expect(s.runtime).toBe('docker');
      expect(s.dockerfilePath).toBe('./Dockerfile');
      expect(s.dockerContext).toBe('.');
    }
  });
});

describe('render.yaml: the database', () => {
  const db = databases[0]!;
  it('is PostgreSQL 16 (the CI version), owned by pgg_owner, database pgg_demo, 1 GB', () => {
    expect(db.postgresMajorVersion).toBe('16');
    const ci = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    expect(ci).toMatch(/image: postgres:16\b/);
    expect(db.user).toBe('pgg_owner');
    expect(db.databaseName).toBe('pgg_demo');
    expect(db.diskSizeGB).toBe(1);
  });
  it('declares ipAllowList present and empty (Render documents an empty list as blocking external connections and an omitted one as allowing all; the effect is not verified here)', () => {
    expect(Object.prototype.hasOwnProperty.call(db, 'ipAllowList')).toBe(true);
    expect(db.ipAllowList).toEqual([]);
  });
});

describe('render.yaml: the web service', () => {
  it('declares one instance and a 1 GB persistent disk (Render documents that a disk stops the old instance before a new one starts; not verified here)', () => {
    expect(web.numInstances).toBe(1);
    const disk = obj(web.disk, 'disk');
    expect(disk.sizeGB).toBe(1); // Render defaults an unspecified size to 10 GB
    expect(String(disk.mountPath)).toMatch(/^\/var\/lib\/[a-z-]+$/); // outside /app (the code) and /tmp (tsx's scratch space)
    expect(web.maxShutdownDelaySeconds).toBeUndefined(); // cannot be changed on a service with a disk
  });

  it('uses the image\'s default command (the server) and the /healthz health check', () => {
    expect(web.dockerCommand).toBeUndefined();
    const cmd = /^CMD (\[.*\])$/m.exec(readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8'))![1]!;
    expect(JSON.parse(cmd)).toEqual(['tsx', 'apps/server/src/index.ts']);
    expect(web.healthCheckPath).toBe('/healthz');
  });

  it('binds all interfaces on Render\'s default port and serves the built UI from the image', () => {
    const env = envOf(web);
    expect(env.get('SERVER_HOST')!.value).toBe('0.0.0.0');
    expect(env.get('SERVER_PORT')!.value).toBe('10000');
    expect(env.get('WEB_ROOT')!.value).toBe('/app/apps/web/dist');
    const dockerfile = readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/^WORKDIR \/app$/m);
    expect(dockerfile).toContain('COPY --from=build /app/apps/web/dist apps/web/dist');
  });

  it('gets the database location from the database without any credential of it, and connects with TLS (no-verify)', () => {
    const env = envOf(web);
    for (const [key, property] of [['PGG_DB_HOST', 'host'], ['PGG_DB_PORT', 'port'], ['PGG_DB_NAME', 'database']] as const) {
      expect(obj(env.get(key)!.fromDatabase, key)).toEqual({ name: 'pgg-demo-db', property });
    }
    const fromDb = envVars(web).filter((e) => sourceOf(e) === 'fromDatabase').map((e) => obj(e.fromDatabase, String(e.key)).property);
    expect(fromDb.sort()).toEqual(['database', 'host', 'port']); // never connectionString, connectionPoolString, user or password: those are the owner's
    expect(env.get('PGG_DB_SSLMODE')!.value).toBe('no-verify');
  });

  it('keeps the startup barrier: with the Blueprint\'s own placeholder origin, the server configuration loader refuses (a startup refusal, not access control)', () => {
    expect(envOf(web).get('PUBLIC_ORIGINS')!.value).toBe('http://exposure-not-approved.invalid');
    expect(() => loadConfig(syntheticEnv(web))).toThrow(/production requires HTTPS origins/);
  });

  it('once the real https origin replaces the placeholder, loads as a production server: pgg_app only, TLS, secure cookie, the agent by host:port', () => {
    const cfg = loadConfig(syntheticEnv(web, { PUBLIC_ORIGINS: 'https://pgg-demo-web.onrender.com' }));
    expect(cfg.nodeEnv).toBe('production');
    expect(cfg.port).toBe(10000);
    expect(cfg.secureCookies).toBe(true);
    expect(cfg.cookieName).toBe('__Host-pgg_session');
    const db = new URL(cfg.databaseUrl);
    expect(db.username).toBe('pgg_app');
    expect(db.hostname).toBe('dpg-fake-internal-host');
    expect(db.pathname).toBe('/pgg_demo');
    expect(db.searchParams.get('sslmode')).toBe('no-verify');
    expect(cfg.agentUrl).toBe('http://pgg-demo-agent:4100');
  });

  it('references the agent service\'s host:port (documented syntax; the resolved value is unverified) and declares generated keys for what only the server needs', () => {
    const env = envOf(web);
    expect(obj(env.get('AGENT_HOSTPORT')!.fromService, 'AGENT_HOSTPORT')).toEqual({ type: 'pserv', name: 'pgg-demo-agent', property: 'hostport' });
    expect(env.has('AGENT_URL')).toBe(false); // the two forms are refused together
    for (const key of ['DIGEST_KEY', 'SESSION_SECRET', 'REQUESTER_HANDLE_SECRET', 'AGENT_INBOUND_KEY']) expect(sourceOf(env.get(key)!), key).toBe('generated');
    expect(sourceOf(env.get('PGG_APP_PASSWORD')!)).toBe('sync-false');
    expect(env.has('INTEGRATION_KEY')).toBe(false); // the agent's credential, never the server's
  });
});

describe('render.yaml: the agent', () => {
  it('is a private service started with the agent program, without a disk or a health-check path', () => {
    expect(agent.dockerCommand).toBe('tsx apps/agent/src/index.ts');
    expect(existsSync(path.join(ROOT, 'apps/agent/src/index.ts'))).toBe(true);
    expect(agent.disk).toBeUndefined();
    expect(agent.healthCheckPath).toBeUndefined(); // private services get TCP checks only
    expect(agent.numInstances).toBe(1); // its pending operations live in memory
  });

  it('binds all interfaces on a port Render does not reserve', () => {
    const env = envOf(agent);
    expect(env.get('AGENT_HOST')!.value).toBe('0.0.0.0');
    const port = Number(env.get('AGENT_PORT')!.value);
    expect(Number.isInteger(port) && port > 1024 && port < 65536).toBe(true);
    expect([10000, 18012, 18013, 19099]).not.toContain(port);
  });

  it('has no database access of any kind', () => {
    for (const e of envVars(agent)) {
      expect(String(e.key), 'no database variable').not.toMatch(/^(PGG_DB_|PG[A-Z]+$|DATABASE_URL$)/);
      expect(e.fromDatabase, String(e.key)).toBeUndefined();
    }
  });

  it('references the web service\'s inbound key and host:port (documented syntax; resolved values unverified) and declares the integration key for entry at creation', () => {
    const env = envOf(agent);
    expect(obj(env.get('AGENT_INBOUND_KEY')!.fromService, 'AGENT_INBOUND_KEY')).toEqual({ type: 'web', name: 'pgg-demo-web', envVarKey: 'AGENT_INBOUND_KEY' });
    expect(sourceOf(env.get('INTEGRATION_KEY')!)).toBe('sync-false');
    expect(obj(env.get('GATEWAY_HOSTPORT')!.fromService, 'GATEWAY_HOSTPORT')).toEqual({ type: 'web', name: 'pgg-demo-web', property: 'hostport' });
    expect(env.has('GATEWAY_URL')).toBe(false);
    expect(gatewayBaseUrl(syntheticEnv(agent))).toBe('http://pgg-demo-web:10000');
  });
});

describe('render.yaml: secrets and credential separation', () => {
  it('every variable has exactly one source, and no service names a variable twice', () => {
    for (const s of services) {
      const keys = envVars(s).map((e) => String(e.key));
      expect(new Set(keys).size, String(s.name)).toBe(keys.length);
      for (const e of envVars(s)) expect(() => sourceOf(e)).not.toThrow();
    }
  });

  it('no secret has a literal value: each is generated by Render, entered at creation, or referenced from another service', () => {
    for (const s of services) {
      for (const e of envVars(s)) {
        if (SECRET_NAME.test(String(e.key))) expect(['generated', 'sync-false', 'fromService'], `${String(s.name)} ${String(e.key)}`).toContain(sourceOf(e));
      }
    }
  });

  it('the runtime services never receive an owner, operator, seed, model or override credential', () => {
    for (const s of services) {
      for (const e of envVars(s)) {
        const key = String(e.key);
        expect(NEVER_ON_RUNTIME, `${String(s.name)} ${key}`).not.toContain(key);
        expect(key, `${String(s.name)} ${key}`).not.toMatch(/^SEED_PASSWORD_/);
      }
    }
  });

  it('defines no environment group, which would hand the same values to every service', () => {
    expect(doc.envVarGroups).toBeUndefined();
    for (const s of services) for (const e of envVars(s)) expect(e.fromGroup).toBeUndefined();
  });

  it('the file contains no long token-like literal (a second, textual check next to the parsed ones)', () => {
    const code = text.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n'); // values only: comments may name long file paths
    expect(code).not.toMatch(/[A-Za-z0-9+/=_-]{32,}/);
    expect(code).not.toMatch(/\bpgg_(int|inb|rsr|mcp)_/);
  });
});
