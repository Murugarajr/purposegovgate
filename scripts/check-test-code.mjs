// Verifies that test-only code (fault injection, the barrier driver) cannot reach a production artifact (task 14.1, decision D5):
//  1. no production source file imports from a test directory or a test-only module, and
//  2. no build output contains a test implementation.
// A built-in positive control proves each scan really detects what it is meant to detect. `--selftest` runs only the control.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const IMPORT_RE = /(?:import|export)\s[^;]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const TEST_SPECIFIER = /(^|\/)(test|tests|__tests__)(\/|$)|(^|\/)(faults|barrier)(\.[a-z]+)?$|\.test$|\.spec$|(^|\/)test-[^/]+$/;
const TEST_IMPLEMENTATIONS = /createBarrierDb|BarrierDriver|createFaultDb|FaultDriver|dropResponseAfterCommit|blockBeforeCommit/;

export function testImportsIn(source) {
  const hits = [];
  for (const m of source.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    if (spec && TEST_SPECIFIER.test(spec)) hits.push(spec);
  }
  return hits;
}
export const containsTestImplementation = (text) => TEST_IMPLEMENTATIONS.test(text);

function* walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

// Positive controls: if either scan stopped detecting, this script must fail, not pass quietly.
function selftest() {
  const bad = [
    `import { createBarrierDb } from '../../test/db/barrier';`,
    `import x from "./faults";`,
    `export * from '../test/db/harness';`,
    `const m = await import('./barrier');`,
    `import y from './test-helpers';`,
  ];
  for (const s of bad) if (testImportsIn(s).length === 0) throw new Error(`selftest: the import scan missed: ${s}`);
  for (const s of [`import { z } from 'zod';`, `import { sql } from 'kysely';`, `import a from './approvals/approvals';`]) {
    if (testImportsIn(s).length) throw new Error(`selftest: the import scan flagged a normal import: ${s}`);
  }
  if (!containsTestImplementation('class BarrierDriver extends PostgresDriver {}')) throw new Error('selftest: the artifact scan missed a barrier driver');
  if (containsTestImplementation('function startSweeper() {}')) throw new Error('selftest: the artifact scan flagged normal code');
}
selftest();
if (process.argv.includes('--selftest')) {
  console.log('check:test-code selftest OK');
  process.exit(0);
}

const root = process.cwd();
const problems = [];
for (const base of ['apps', 'packages']) {
  if (!existsSync(path.join(root, base))) continue;
  for (const pkg of readdirSync(path.join(root, base))) {
    for (const file of walk(path.join(root, base, pkg, 'src'))) {
      if (!/\.(ts|tsx|mjs|js)$/.test(file) || /\.(test|spec)\./.test(file)) continue;
      for (const spec of testImportsIn(readFileSync(file, 'utf8'))) problems.push(`${path.relative(root, file)} imports test-only code: ${spec}`);
    }
    for (const out of ['dist', 'build']) {
      for (const file of walk(path.join(root, base, pkg, out))) {
        if (!/\.(js|mjs|cjs|map|html)$/.test(file)) continue;
        if (containsTestImplementation(readFileSync(file, 'utf8'))) problems.push(`${path.relative(root, file)} contains a test implementation`);
      }
    }
  }
}
if (problems.length) {
  console.error(`check:test-code FAILED:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(1);
}
console.log('check:test-code OK (no production source imports test-only code; no build output contains a test implementation)');
