// Repository-wide secret scan (task 1.3). Reports file:line and pattern name only; never prints the matched value.
// A line containing "check-secrets:allow" is skipped (used for deliberate fake values in tests).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PATTERNS = [
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['OpenAI-style key', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['AWS access key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/],
  ['PurposeGovGate credential', /\bpgg_(int|rsr|mcp|inb)_[A-Za-z0-9_-]{16,}/],
  ['assigned credential', /\b(api[_-]?key|secret|token|passwd|password|bearer)\b["']?\s*[:=]\s*["'][A-Za-z0-9/+=_-]{16,}["']/i],
];

export function scanText(text) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    if (line.includes('check-secrets:allow')) return;
    for (const [name, re] of PATTERNS) if (re.test(line)) hits.push({ line: i + 1, name });
  });
  return hits;
}

if (process.argv.includes('--selftest')) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pgg-secrets-'));
  const f = path.join(dir, 'planted.txt');
  // Assembled at runtime so this file itself never contains a matching literal.
  writeFileSync(f, `const k = "${'pgg_int_'}${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'}";\n`);
  const planted = scanText(readFileSync(f, 'utf8')).length > 0;
  rmSync(dir, { recursive: true, force: true });
  if (!planted) {
    console.error('SELFTEST FAIL: planted fake credential was not detected');
    process.exit(1);
  }
  console.log('selftest: planted fake credential detected');
  process.exit(0);
}

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' })
  .split('\n')
  .filter((f) => f && !/package-lock\.json$/.test(f) && !f.startsWith('.kiro/') && !f.startsWith('docs/'));
let bad = 0;
for (const f of files) {
  let text;
  try {
    text = readFileSync(f, 'utf8');
  } catch {
    continue;
  }
  for (const h of scanText(text)) {
    console.error(`${f}:${h.line}: possible secret (${h.name})`);
    bad++;
  }
}
if (bad) {
  console.error(`check:secrets FAILED with ${bad} finding(s)`);
  process.exit(1);
}
console.log(`check:secrets OK (${files.length} files scanned)`);
