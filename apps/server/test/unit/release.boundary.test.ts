import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// R32.14, design 3.7: the release module, the dispatch sweeper and reconciliation have NO import path to the model adapter. The lint rule checks
// direct imports; this test follows the VALUE imports transitively (type-only imports are erased and carry no code), so a path through another
// module is caught too.
const SRC = path.resolve(__dirname, '../../src');
const valueImports = (file: string): string[] => {
  const text = readFileSync(file, 'utf8');
  const out: string[] = [];
  for (const m of text.matchAll(/^import\s+(?!type\b)([^;]*?)\s+from\s+'(\.[^']+)';/gms)) {
    const named = m[1]!;
    // `import { type A, type B }` has no value import left
    if (/^\{[^}]*\}$/.test(named.trim()) && named.replace(/[{}]/g, '').split(',').map((s) => s.trim()).filter(Boolean).every((s) => s.startsWith('type '))) continue;
    out.push(m[2]!);
  }
  for (const m of text.matchAll(/^export\s+\*\s+from\s+'(\.[^']+)';/gm)) out.push(m[1]!);
  return out;
};
const resolve = (from: string, spec: string): string => {
  const base = path.resolve(path.dirname(from), spec);
  for (const c of [`${base}.ts`, path.join(base, 'index.ts')]) { try { readFileSync(c); return c; } catch { /* next */ } }
  return base;
};
function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    try { for (const s of valueImports(f)) stack.push(resolve(f, s)); } catch { /* not a source file we own */ }
  }
  return seen;
}
describe('S5: the monitor, the read views, the read API and the token module reach neither the model adapter nor the hosted-call and release code (D8; V-03 adds the database layer)', () => {
  const dirs = ['monitor', 'views'];
  const entries = [
    ...dirs.flatMap((d) => (readdirSync(path.join(SRC, d))).filter((f) => f.endsWith('.ts')).map((f) => `${d}/${f}`)),
    'routes/read.ts', 'routes/views.ts', 'mcp-tokens.ts',
  ];
  it.each(entries)('%s reaches nothing under src/model/ or src/execute/', (rel) => {
    const closure = [...reachable(path.join(SRC, rel))];
    expect(closure.filter((f) => f.includes(`${path.sep}model${path.sep}`) || f.includes(`${path.sep}execute${path.sep}`))).toEqual([]);
  });
  it('the files are enumerated (a rename or a new file cannot silently leave the check)', () => {
    expect(entries.length).toBeGreaterThan(14);
    expect(entries).toEqual(expect.arrayContaining(['monitor/worker.ts', 'monitor/settings.ts', 'views/visibility.ts', 'views/audit.ts', 'routes/read.ts']));
  });
});
describe('no import path to the model adapter', () => {
  it.each(['execute/release.ts', 'execute/dispatch-sweeper.ts', 'db/reconcile.ts'])('%s reaches nothing under src/model/', (rel) => {
    const closure = [...reachable(path.join(SRC, rel))];
    expect(closure.filter((f) => f.includes(`${path.sep}model${path.sep}`))).toEqual([]);
  });
  it('the check can fail: the intake module does reach the adapter', () => {
    expect([...reachable(path.join(SRC, 'intake/intake.ts'))].some((f) => f.includes(`${path.sep}model${path.sep}`))).toBe(true);
  });
});
