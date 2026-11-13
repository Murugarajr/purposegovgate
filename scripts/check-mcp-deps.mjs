// Dependency-boundary check for apps/mcp (task 1.2; requirement 22.2; design 2.6 "No bypass").
// The MCP server is a read-only client of the HTTP API. It must have no database driver, no database URL and no path to
// server internals. This script walks the real dependency tree recorded in package-lock.json and scans apps/mcp/src.
//
//   node scripts/check-mcp-deps.mjs                    check this repository
//   node scripts/check-mcp-deps.mjs --root <dir>       check another tree laid out the same way (used by the tests)
//   node scripts/check-mcp-deps.mjs --selftest         plant a prohibited dependency in a temp tree and require a failure
//
// Exit codes: 0 clean, 1 boundary violation, 2 cannot check (missing or unreadable files).
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MCP_DIR = 'apps/mcp';
/** Packages that must never appear anywhere in the MCP dependency tree. */
export const PROHIBITED_PACKAGES = new Set(['pg', 'kysely', '@pgg/server']);
/** Source text that would give the MCP server a database connection. Built from parts so this file does not match itself. */
const DB_REFERENCE = new RegExp(
  ['DATABASE' + '_URL', 'PGG_(APP|OWNER|OPERATOR_DB)_' + 'PASSWORD', 'postgres(ql)?:' + '//', "from ['\"]pg['\"]", "from ['\"]kysely['\"]"].join('|'),
);

class CannotCheck extends Error {}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new CannotCheck(`cannot read ${file}: ${err.code ?? err.message}`);
  }
};

/** Resolves a dependency the way Node does: nested node_modules first, then each enclosing level, then the root. */
function resolve(packages, fromPath, name) {
  let base = fromPath;
  for (;;) {
    const candidate = `${base}/node_modules/${name}`.replace(/^\//, '');
    if (packages[candidate]) return candidate;
    if (!base) return null;
    const i = base.lastIndexOf('node_modules/');
    base = i > 0 ? base.slice(0, i - 1) : '';
  }
}

/** Returns an array of violation strings. Pure apart from reading files under `root`. */
export function checkMcpDeps(root) {
  const lock = readJson(path.join(root, 'package-lock.json'));
  const packages = lock.packages;
  if (!packages || !packages[MCP_DIR]) throw new CannotCheck(`package-lock.json has no entry for ${MCP_DIR}; run npm install`);
  const violations = [];

  // 1. Walk the dependency tree of the MCP workspace, following workspace links.
  const seen = new Set();
  const walk = (pkgPath, chain) => {
    if (seen.has(pkgPath)) return;
    seen.add(pkgPath);
    let entry = packages[pkgPath];
    if (entry?.link && entry.resolved) entry = packages[entry.resolved] ?? entry;
    const deps = { ...entry?.dependencies, ...entry?.optionalDependencies, ...entry?.peerDependencies };
    for (const name of Object.keys(deps)) {
      const via = [...chain, name];
      if (PROHIBITED_PACKAGES.has(name)) {
        violations.push(`prohibited dependency "${name}" in the ${MCP_DIR} tree: ${via.join(' -> ')}`);
        continue;
      }
      const child = resolve(packages, pkgPath, name);
      if (child) walk(child, via);
    }
  };
  walk(MCP_DIR, [MCP_DIR]);

  // 2. Development dependencies of the workspace itself (tests and tooling could import a driver too).
  const pkg = readJson(path.join(root, MCP_DIR, 'package.json'));
  for (const name of Object.keys({ ...pkg.devDependencies })) {
    if (PROHIBITED_PACKAGES.has(name)) violations.push(`prohibited devDependency "${name}" in ${MCP_DIR}/package.json`);
  }

  // 3. Source scan: no database URL or driver import, even if a package were hoisted in from elsewhere.
  const scan = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules') scan(p);
      } else if (/\.(m?[jt]sx?)$/.test(e.name) && !/\.test\.[mc]?[jt]sx?$/.test(e.name)) {
        readFileSync(p, 'utf8')
          .split('\n')
          .forEach((line, i) => {
            if (DB_REFERENCE.test(line)) violations.push(`${path.relative(root, p)}:${i + 1}: database reference in MCP source`);
          });
      }
    }
  };
  try {
    scan(path.join(root, MCP_DIR, 'src'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  return violations;
}

function selftest() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pgg-mcpdeps-'));
  try {
    mkdirSync(path.join(dir, MCP_DIR, 'src'), { recursive: true });
    writeFileSync(path.join(dir, MCP_DIR, 'package.json'), JSON.stringify({ name: '@pgg/mcp', dependencies: { helper: '1' } }));
    writeFileSync(
      path.join(dir, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          [MCP_DIR]: { name: '@pgg/mcp', dependencies: { helper: '1' } },
          'node_modules/helper': { version: '1.0.0', dependencies: { pg: '8' } }, // a prohibited driver, one level down
          'node_modules/pg': { version: '8.0.0' },
        },
      }),
    );
    const found = checkMcpDeps(dir).some((v) => v.includes('"pg"'));
    if (!found) {
      console.error('SELFTEST FAIL: a planted pg dependency was not detected');
      return 1;
    }
    console.log('selftest: planted prohibited dependency detected');
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes('--selftest')) process.exit(selftest());
    const i = process.argv.indexOf('--root');
    const root = i >= 0 ? path.resolve(process.argv[i + 1] ?? '') : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const violations = checkMcpDeps(root);
    if (violations.length) {
      for (const v of violations) console.error(`check:mcp-deps: ${v}`);
      console.error(`check:mcp-deps FAILED with ${violations.length} violation(s)`);
      process.exit(1);
    }
    console.log('check:mcp-deps OK (no database driver, database URL or server internals reachable from apps/mcp)');
  } catch (err) {
    if (err instanceof CannotCheck) {
      console.error(`check:mcp-deps cannot run: ${err.message}`);
      process.exit(2);
    }
    throw err;
  }
}
