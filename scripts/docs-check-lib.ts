// The rules of `npm run docs:check` (task 30, S6 amendment 11), as functions of a repository root, so they are tested on small fixture trees. Nothing here talks to a database or the network.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { LIMITATIONS } from '../packages/core/src/read-model';
import type { NoticeData } from './notices-collect';
import { PERMISSIVE_RUNTIME, classify, dataCoverage, renderNotices, type LockFile } from './notices-lib';

export interface Finding {
  file: string;
  rule: string;
  message: string;
}
export interface CheckOptions {
  root: string;
  /** The final submission check: a LICENSE file is then required. */
  final: boolean;
  /** The in-app limitations. Injected so a test can use its own list. */
  limitations?: readonly { id: string; source: string; text: string }[];
}

/** The submission documents. A claim anywhere in these is checked; the design history under .kiro and the long working notes are not submission text. */
export const REQUIRED_FILES = [
  'README.md',
  'docs/DEMO.md',
  'docs/RESET.md',
  'docs/DEMO_DATA.md',
  'docs/ORIGINALITY.md',
  'docs/THIRD_PARTY_NOTICES.md',
  'docs/EVALUATION.md',
  'docs/DEPLOY.md',
] as const;
export const README_SECTIONS = [
  'What it does', 'Quick start', 'Demo script', 'Limitations', 'Intentional behaviors', 'Reset and maintenance', 'Deployment', 'Performance', 'How Kiro was used', 'Originality and third-party software', 'License',
] as const;
export const LICENSE_PENDING_LINE = 'License: not yet chosen';

/** Collapses whitespace, blockquote markers, emphasis and typographic quotes, so a statement can be compared wherever it is wrapped or styled. */
export const normalize = (s: string): string =>
  s.replace(/^[ \t]*>[ \t]?/gm, '').replace(/[*_`]/g, '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();

// --- claims -------------------------------------------------------------------------------------------------------------------------------------------------------------------------
interface Claim {
  name: string;
  re: RegExp;
}
/** Words that, unqualified, would overclaim (R25.1 to R25.5). Each is allowed only when negated nearby in the same sentence, as in "not tamper-proof" or "not exactly-once provider execution". */
export const CLAIMS: Claim[] = [
  { name: 'tamper-proof', re: /tamper[- ]?(proof|evident|resistant)/gi },
  { name: 'exactly-once', re: /exactly[- ]once/gi },
  { name: 'compliant', re: /\bcompliant\b/gi },
  { name: 'certified', re: /\bcertified\b/gi },
  { name: 'production-ready', re: /production[- ]ready/gi },
  { name: 'prevents all', re: /\bprevent(s|ed)? (all|every)\b/gi },
  { name: 'guarantee', re: /\bguarantee[sd]?\b/gi },
  { name: 'safety score', re: /\bsafety score\b/gi },
  { name: 'ensures compliance', re: /\b(ensure|ensures|achieve|achieves|provide|provides|deliver|delivers) (legal |regulatory )?compliance\b/gi },
  { name: 'secure claim', re: /\b(100% secure|unhackable|fully secure)\b/gi },
  { name: 'named regime', re: /\b(SOC ?2|ISO ?27001|HIPAA|PCI[- ]DSS)\b/g },
];
const NEGATION = /\b(not|no|never|nor|neither|without|cannot|can't|isn't|aren't|doesn't|don't|does not|do not|none|nothing|refuses?|rejects?|forbids?|avoid|n't)\b/i;
/** The sentence of `text` that contains offset `at`, up to `at`. Sentences end at . ! ? or a line break. */
const sentenceBefore = (text: string, at: number): string => {
  const start = Math.max(text.lastIndexOf('.', at - 1), text.lastIndexOf('!', at - 1), text.lastIndexOf('?', at - 1), text.lastIndexOf('\n', at - 1)) + 1;
  return text.slice(Math.max(start, at - 160), at);
};
/** Flags each unqualified occurrence of a claim. Code fences are skipped (commands and examples are not claims). */
export function scanClaims(file: string, rawText: string): Finding[] {
  const text = rawText.replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\n]/g, ' '));
  const out: Finding[] = [];
  for (const { name, re } of CLAIMS) {
    for (const m of text.matchAll(new RegExp(re.source, re.flags))) {
      if (!NEGATION.test(sentenceBefore(text, m.index!))) {
        const line = text.slice(0, m.index!).split('\n').length;
        out.push({ file, rule: 'claims', message: `line ${line}: "${m[0]}" (${name}) appears without a negation in its sentence. Say what is not claimed, or remove it (R25)` });
      }
    }
  }
  return out;
}

// --- the checks ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
const read = (root: string, f: string): string | undefined => {
  try {
    return readFileSync(path.join(root, f), 'utf8');
  } catch {
    return undefined;
  }
};

/** The novelty statement as the implementation notes (section 10.3) give it. It is the source of truth: ORIGINALITY.md and the README must repeat it word for word. */
export function canonicalNovelty(root: string): string | undefined {
  const notes = read(root, 'docs/implementation-notes.md');
  const m = notes && /^[ \t]*> (PurposeGovGate combines .*)$/m.exec(notes);
  return m ? m[1] : undefined;
}

export function checkDocs(opts: CheckOptions): Finding[] {
  const { root } = opts;
  const out: Finding[] = [];
  const limitations = opts.limitations ?? LIMITATIONS;

  // 1. The files exist and are not empty.
  const texts = new Map<string, string>();
  for (const f of REQUIRED_FILES) {
    const t = read(root, f);
    if (t === undefined) out.push({ file: f, rule: 'files', message: 'required file is missing' });
    else if (t.trim().length < 80) out.push({ file: f, rule: 'files', message: 'required file is empty' });
    else texts.set(f, t);
  }

  // 2. The license. The project's license is a decision still open (D-LIC): until then the README says so and no LICENSE exists; the final check requires one.
  const license = read(root, 'LICENSE');
  const readme = texts.get('README.md') ?? '';
  if (license === undefined || license.trim() === '') {
    if (opts.final) out.push({ file: 'LICENSE', rule: 'license', message: 'LICENSE is required for the final submission (decision D-LIC is open)' });
    else if (!readme.includes(LICENSE_PENDING_LINE)) out.push({ file: 'README.md', rule: 'license', message: `with no LICENSE file the README must say "${LICENSE_PENDING_LINE}"` });
  } else if (readme.includes(LICENSE_PENDING_LINE)) {
    out.push({ file: 'README.md', rule: 'license', message: 'a LICENSE file exists but the README still says the license is not chosen' });
  }

  // 3. The novelty statement, verbatim, in ORIGINALITY.md and the README.
  const novelty = canonicalNovelty(root);
  if (!novelty) out.push({ file: 'docs/implementation-notes.md', rule: 'novelty', message: 'the canonical novelty statement (section 10.3) was not found' });
  else {
    for (const f of ['docs/ORIGINALITY.md', 'README.md']) {
      const t = texts.get(f);
      if (t !== undefined && !normalize(t).includes(normalize(novelty))) out.push({ file: f, rule: 'novelty', message: 'does not contain the novelty statement verbatim' });
    }
  }

  // 4. The limitations: the README repeats every statement of the in-app view, and that view covers every clause of R25.4.
  const normReadme = normalize(readme);
  for (const l of limitations) {
    if (!normReadme.includes(normalize(l.text))) out.push({ file: 'README.md', rule: 'limitations', message: `missing limitation "${l.id}" (${l.source}), verbatim: ${l.text}` });
  }
  const req = read(root, '.kiro/specs/purposegovgate-mvp/requirements.md');
  if (req) {
    const line = /^4\. THE System SHALL display, in an in-application limitations view[^\n]*$/m.exec(req.slice(req.indexOf('### Requirement 25')))?.[0];
    if (!line) out.push({ file: '.kiro/specs/purposegovgate-mvp/requirements.md', rule: 'limitations', message: 'R25.4 was not found' });
    else {
      const clauses = line.split(': ').slice(1).join(': ').split(';').map((c) => c.trim()).filter(Boolean);
      const covered = limitations.filter((l) => l.source.startsWith('R25.4')).length;
      if (clauses.length !== covered) out.push({ file: 'packages/core/src/read-model.ts', rule: 'limitations', message: `R25.4 lists ${clauses.length} limitations but the in-app view carries ${covered} items sourced from R25.4` });
    }
  }

  // 5. README sections.
  for (const s of README_SECTIONS) {
    if (!new RegExp(`^#{2,3} ${s.replace(/[()]/g, '\\$&')}\\b`, 'm').test(readme)) out.push({ file: 'README.md', rule: 'sections', message: `missing section "${s}"` });
  }

  // 6. Claims.
  for (const [f, t] of texts) if (f !== 'docs/THIRD_PARTY_NOTICES.md') out.push(...scanClaims(f, t));

  // 7. The notices are generated from the lock file, current, and the runtime section holds only permissive licenses.
  const lockText = read(root, 'package-lock.json');
  const notices = texts.get('docs/THIRD_PARTY_NOTICES.md');
  if (lockText && notices !== undefined) {
    const lock = JSON.parse(lockText) as LockFile;
    const dataText = read(root, 'scripts/notices-data.json');
    const data = dataText ? (JSON.parse(dataText) as NoticeData) : undefined;
    if (data) {
      const { missing, stale } = dataCoverage(lock, data);
      if (missing.length) out.push({ file: 'scripts/notices-data.json', rule: 'notices', message: `no copyright or license data for: ${missing.join(', ')}. Run \`npm ci\` and \`npm run notices -- --collect\`` });
      if (stale.length) out.push({ file: 'scripts/notices-data.json', rule: 'notices', message: `data for packages the lock file no longer has: ${stale.join(', ')}. Run \`npm run notices -- --collect\`` });
    }
    if (renderNotices(lock, data) !== notices) out.push({ file: 'docs/THIRD_PARTY_NOTICES.md', rule: 'notices', message: 'is not current with package-lock.json: run `npm run notices`' });
    const { runtime, unknownLicense } = classify(lock);
    const review = runtime.filter((p) => !PERMISSIVE_RUNTIME.has(p.license));
    if (review.length) out.push({ file: 'docs/THIRD_PARTY_NOTICES.md', rule: 'notices', message: `runtime packages with a license that needs review: ${review.map((p) => `${p.name} (${p.license})`).join(', ')}` });
    if (unknownLicense.length) out.push({ file: 'docs/THIRD_PARTY_NOTICES.md', rule: 'notices', message: `licenses not recorded in the lock file: ${unknownLicense.join(', ')}` });
    if (!/^## Runtime dependencies$/m.test(notices) || !/^## Development dependencies$/m.test(notices)) out.push({ file: 'docs/THIRD_PARTY_NOTICES.md', rule: 'notices', message: 'needs separate runtime and development sections' });
  } else if (!lockText) out.push({ file: 'package-lock.json', rule: 'notices', message: 'is missing' });

  // 8. Honest measurement: while EVALUATION.md says NOT RUN, its measured-results section holds no measured-looking number.
  const evaluation = texts.get('docs/EVALUATION.md');
  if (evaluation !== undefined) {
    const at = evaluation.search(/^## Measured results$/m);
    const rest = at >= 0 ? evaluation.slice(at + '## Measured results'.length) : '';
    const next = rest.search(/^## /m);
    const measured = next >= 0 ? rest.slice(0, next) : rest;
    if (at < 0) out.push({ file: 'docs/EVALUATION.md', rule: 'evaluation', message: 'has no "Measured results" section' });
    else if (/NOT RUN/.test(measured) && /\b\d+(\.\d+)?\s*(ms|s|seconds|milliseconds)\b/i.test(measured)) out.push({ file: 'docs/EVALUATION.md', rule: 'evaluation', message: 'says NOT RUN but the measured-results section contains a number with a unit' });
    if (!/NOT RUN/.test(measured) && !/Measured on:/.test(measured)) out.push({ file: 'docs/EVALUATION.md', rule: 'evaluation', message: 'measured results must state the host they were measured on' });
  }

  // 9. Relative links resolve.
  for (const [f, t] of texts) {
    for (const m of t.replace(/```[\s\S]*?```/g, '').matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const target = m[1]!.split('#')[0]!;
      if (!target || /^(https?:|mailto:)/.test(target)) continue;
      if (!existsSync(path.join(root, path.dirname(f), target))) out.push({ file: f, rule: 'links', message: `link target does not exist: ${m[1]}` });
    }
  }
  return out;
}
