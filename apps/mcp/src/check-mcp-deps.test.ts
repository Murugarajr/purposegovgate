import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

// Positive controls for scripts/check-mcp-deps.mjs: the check must FAIL on a prohibited dependency, not only pass on a clean tree.
const SCRIPT = fileURLToPath(new URL('../../../scripts/check-mcp-deps.mjs', import.meta.url));
const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Lock = Record<string, unknown>;
function fixture(opts: { lock: Lock; mcpPackage?: object; source?: string; omitLock?: boolean }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pgg-mcpdeps-test-'));
  dirs.push(dir);
  mkdirSync(path.join(dir, 'apps/mcp/src'), { recursive: true });
  writeFileSync(path.join(dir, 'apps/mcp/package.json'), JSON.stringify(opts.mcpPackage ?? { name: '@pgg/mcp' }));
  if (opts.source !== undefined) writeFileSync(path.join(dir, 'apps/mcp/src/index.ts'), opts.source);
  if (!opts.omitLock) writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: opts.lock }));
  return dir;
}
const run = (root: string) => {
  const r = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const mcp = (deps: Record<string, string> = {}) => ({ 'apps/mcp': { name: '@pgg/mcp', dependencies: deps } });

describe('check-mcp-deps', () => {
  it('passes on the real repository tree', () => {
    const r = spawnSync(process.execPath, [SCRIPT], { cwd: REPO, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
  });

  it('passes on a clean tree that depends only on an SDK and a utility', () => {
    const root = fixture({
      lock: { ...mcp({ sdk: '1' }), 'node_modules/sdk': { version: '1.0.0', dependencies: { zod: '4' } }, 'node_modules/zod': { version: '4.0.0' } },
      source: 'export const x = fetch;\n',
    });
    expect(run(root)).toMatchObject({ code: 0 });
  });

  it('FAILS on a direct pg dependency', () => {
    const root = fixture({ lock: { ...mcp({ pg: '8' }), 'node_modules/pg': { version: '8.0.0' } } });
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.out).toContain('prohibited dependency "pg"');
  });

  it('FAILS on a direct kysely dependency', () => {
    const r = run(fixture({ lock: { ...mcp({ kysely: '1' }), 'node_modules/kysely': { version: '1.0.0' } } }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('"kysely"');
  });

  it('FAILS on a transitive pg dependency and names the chain', () => {
    const root = fixture({
      lock: {
        ...mcp({ a: '1' }),
        'node_modules/a': { version: '1.0.0', dependencies: { b: '1' } },
        'node_modules/b': { version: '1.0.0', dependencies: { pg: '8' } },
        'node_modules/pg': { version: '8.0.0' },
      },
    });
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.out).toContain('apps/mcp -> a -> b -> pg');
  });

  it('FAILS when the prohibited package arrives through a workspace link (the way @pgg/server would)', () => {
    const root = fixture({
      lock: {
        ...mcp({ '@pgg/core': '*' }),
        'node_modules/@pgg/core': { resolved: 'packages/core', link: true },
        'packages/core': { name: '@pgg/core', dependencies: { kysely: '1' } },
        'node_modules/kysely': { version: '1.0.0' },
      },
    });
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.out).toContain('@pgg/core -> kysely');
  });

  it('FAILS on a dependency on server internals', () => {
    const r = run(fixture({ lock: { ...mcp({ '@pgg/server': '*' }) } }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('"@pgg/server"');
  });

  it('FAILS on a prohibited devDependency', () => {
    const r = run(fixture({ lock: mcp(), mcpPackage: { name: '@pgg/mcp', devDependencies: { pg: '8' } } }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('devDependency "pg"');
  });

  it('resolves a nested copy first, so a prohibited package hidden below a parent is still found', () => {
    const root = fixture({
      lock: {
        ...mcp({ a: '1' }),
        'node_modules/a': { version: '1.0.0', dependencies: { b: '1' } },
        'node_modules/a/node_modules/b': { version: '2.0.0', dependencies: { kysely: '1' } },
        'node_modules/b': { version: '1.0.0' },
      },
    });
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.out).toContain('a -> b -> kysely');
  });

  it('FAILS when MCP source gets a database URL or a driver import, even with no declared dependency', () => {
    const dbUrl = ['DATABASE', 'URL'].join('_');
    for (const source of [`const u = process.env.${dbUrl};\n`, `import pg from 'pg';\n`, `import { Kysely } from "kysely";\n`]) {
      const r = run(fixture({ lock: mcp(), source }));
      expect(r.code, source).toBe(1);
      expect(r.out).toContain('database reference in MCP source');
    }
  });

  it('exits 2, not 0, when it cannot check', () => {
    expect(run(fixture({ lock: mcp(), omitLock: true })).code).toBe(2);
    expect(run(fixture({ lock: { 'node_modules/x': {} } })).code).toBe(2); // lockfile without an apps/mcp entry
  });

  it('--selftest plants a violation and requires the check to catch it', () => {
    const r = spawnSync(process.execPath, [SCRIPT, '--selftest'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('planted prohibited dependency detected');
  });
});
