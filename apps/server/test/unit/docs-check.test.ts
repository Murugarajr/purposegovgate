import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { LICENSE_PENDING_LINE, README_SECTIONS, REQUIRED_FILES, canonicalNovelty, checkDocs, normalize, scanClaims, type Finding } from '../../../../scripts/docs-check-lib';
import { isCopyrightLine, templateOf, type NoticeData } from '../../../../scripts/notices-collect';
import { classify, dataCoverage, renderNotices, type LockFile } from '../../../../scripts/notices-lib';
// Task 30 (R24, R25, S6 amendment 11): `npm run docs:check` and the notices generator, tested on small fixture trees so each rule is shown to fail when it should, and the repository's own
// documents are shown to pass.
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const NOVELTY = 'PurposeGovGate combines a registered agent inventory, purpose-bound least-privilege permissions, and operational monitoring in one focused workflow. It does not claim to invent agent identity.';
const LIMS = [
  { id: 'a', source: 'R25.4', text: 'Audit storage is append-only under normal application controls. It is not tamper-proof.' },
  { id: 'b', source: 'R25.4', text: 'The Gateway governs only the Supported Integration.' },
];
const LOCK: LockFile = {
  packages: {
    '': {},
    'apps/server': {},
    'node_modules/@pgg/core': { link: true },
    'node_modules/fastify': { version: '5.0.0', license: 'MIT', resolved: 'https://x/fastify.tgz' },
    'node_modules/vitest': { version: '5.1.0', license: 'MIT', dev: true, resolved: 'https://x/vitest.tgz' },
    'node_modules/axe-core': { version: '4.0.0', license: 'MPL-2.0', dev: true, resolved: 'https://x/axe.tgz' },
    'node_modules/fastify/node_modules/inner': { version: '1.0.0', license: 'ISC', resolved: 'https://x/inner.tgz' },
  },
};
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

interface Tree { [file: string]: string }
/** A repository root that passes every rule; each test spoils one thing. */
function goodTree(over: Tree = {}, lock: LockFile = LOCK): { root: string; files: Tree } {
  const readme = [
    '# Fixture', '', `**${LICENSE_PENDING_LINE}.**`, '',
    ...README_SECTIONS.map((s) => `## ${s}\n\nText for ${s}.\n`),
    '## Limitations text', '', ...LIMS.map((l) => `- ${l.text}`), '', `> ${NOVELTY}`, '', 'See [the runbook](docs/RESET.md#steps).',
  ].join('\n');
  const filler = (t: string) => `# ${t}\n\n${'This document describes one thing in plain words. '.repeat(3)}\n`;
  const files: Tree = {
    'README.md': readme,
    'docs/implementation-notes.md': `# Notes\n\n- Originality document:\n  > ${NOVELTY}\n`,
    'docs/ORIGINALITY.md': `# Originality\n\n> ${NOVELTY}\n`,
    'docs/THIRD_PARTY_NOTICES.md': renderNotices(lock),
    'docs/EVALUATION.md': `# Evaluation\n\n${'Targets are targets. '.repeat(6)}\n\n## Measured results\n\nNOT RUN.\n\n## What these numbers cannot show\n\nThey cover one machine.\n`,
    'package-lock.json': JSON.stringify(lock),
  };
  for (const f of REQUIRED_FILES) files[f] ??= filler(f);
  Object.assign(files, over);
  const root = mkdtempSync(path.join(tmpdir(), 'pgg-docs-'));
  dirs.push(root);
  for (const [f, t] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), t);
  }
  return { root, files };
}
const run = (over: Tree = {}, opts: { final?: boolean; lock?: LockFile } = {}): Finding[] => {
  const { root } = goodTree(over, opts.lock);
  return checkDocs({ root, final: opts.final ?? false, limitations: LIMS });
};
const rules = (f: Finding[]) => f.map((x) => x.rule);

describe('docs:check on fixture trees', () => {
  it('passes a tree that satisfies every rule', () => {
    expect(run()).toEqual([]);
  });
  it('fails a missing or empty required file', () => {
    expect(run({ 'docs/RESET.md': '' }).map((f) => `${f.rule}:${f.file}`)).toContain('files:docs/RESET.md');
    const { root } = goodTree();
    rmSync(path.join(root, 'docs/DEPLOY.md'));
    expect(checkDocs({ root, final: false, limitations: LIMS }).map((f) => `${f.rule}:${f.file}`)).toContain('files:docs/DEPLOY.md');
  });
  it('requires the novelty statement, verbatim, in ORIGINALITY.md and the README', () => {
    expect(canonicalNovelty(goodTree().root)).toBe(NOVELTY);
    expect(run({ 'docs/ORIGINALITY.md': `# Originality\n\n> ${NOVELTY.replace('registered', 'recorded')}\n` }).map((f) => `${f.rule}:${f.file}`)).toContain('novelty:docs/ORIGINALITY.md');
    expect(run({ 'README.md': goodTree().files['README.md']!.replace(NOVELTY, 'something else') }).map((f) => `${f.rule}:${f.file}`)).toContain('novelty:README.md');
    // wrapping and blockquote markers do not matter; wording does
    const cut = NOVELTY.indexOf(' ', 60);
    expect(run({ 'docs/ORIGINALITY.md': `> ${NOVELTY.slice(0, cut)}\n> ${NOVELTY.slice(cut + 1)}\n` })).toEqual([]);
  });
  it('requires every limitation of the in-app list in the README, word for word', () => {
    const readme = goodTree().files['README.md']!;
    const f = run({ 'README.md': readme.replace(LIMS[1]!.text, 'The gateway governs most things.') });
    expect(f.filter((x) => x.rule === 'limitations')).toHaveLength(1);
    expect(f[0]!.message).toContain('"b"');
  });
  it('requires each README section', () => {
    const readme = goodTree().files['README.md']!;
    expect(run({ 'README.md': readme.replace('## Deployment', '## Hosting') }).map((f) => f.message)).toContain('missing section "Deployment"');
  });
  it('rejects links to files that do not exist, and ignores web links and fenced code', () => {
    const readme = goodTree().files['README.md']!;
    expect(rules(run({ 'README.md': `${readme}\n[gone](docs/NOPE.md)\n` }))).toEqual(['links']);
    expect(run({ 'README.md': `${readme}\n[web](https://example.test/x) [top](#limitations)\n\`\`\`\n[x](nowhere.md)\n\`\`\`\n` })).toEqual([]);
  });
  it('the license rule: pending line without a LICENSE file; contradiction with one; required with --final', () => {
    const readme = goodTree().files['README.md']!;
    expect(rules(run({ 'README.md': readme.replace(LICENSE_PENDING_LINE, 'License: MIT') }))).toEqual(['license']);
    expect(rules(run({ LICENSE: 'MIT License\n' }))).toEqual(['license']); // a LICENSE file but the README still says pending
    expect(run({ LICENSE: 'MIT License\n', 'README.md': readme.replace(LICENSE_PENDING_LINE, 'Licensed under MIT') })).toEqual([]);
    expect(rules(run({}, { final: true }))).toEqual(['license']);
    expect(run({ LICENSE: 'MIT License\n', 'README.md': readme.replace(LICENSE_PENDING_LINE, 'Licensed under MIT') }, { final: true })).toEqual([]);
  });
  it('the evaluation rule: NOT RUN may not sit beside a number with a unit; real results must name the host', () => {
    const base = goodTree().files['docs/EVALUATION.md']!;
    expect(rules(run({ 'docs/EVALUATION.md': base.replace('NOT RUN.', 'NOT RUN. p95 was 312 ms.') }))).toEqual(['evaluation']);
    expect(rules(run({ 'docs/EVALUATION.md': base.replace('NOT RUN.', 'p95 was 312 ms.') }))).toEqual(['evaluation']); // measured, but no host
    expect(run({ 'docs/EVALUATION.md': base.replace('NOT RUN.', 'Measured on: darwin, 10 cores.\n\np95 was 312 ms.') })).toEqual([]);
    expect(rules(run({ 'docs/EVALUATION.md': base.replace('## Measured results', '## Results') }))).toContain('evaluation');
  });
  it('the notices rule: stale file, review-needed runtime licenses, missing license data', () => {
    expect(rules(run({ 'docs/THIRD_PARTY_NOTICES.md': `${renderNotices(LOCK)}\nhand edit\n` }))).toEqual(['notices']);
    const gpl: LockFile = { packages: { ...LOCK.packages, 'node_modules/copyleft': { version: '1.0.0', license: 'GPL-3.0', resolved: 'https://x/c.tgz' } } };
    const f = run({}, { lock: gpl });
    expect(rules(f)).toEqual(['notices']);
    expect(f[0]!.message).toContain('copyleft (GPL-3.0)');
    const unknown: LockFile = { packages: { ...LOCK.packages, 'node_modules/nolicense': { version: '1.0.0', resolved: 'https://x/n.tgz' } } };
    expect(run({}, { lock: unknown }).map((x) => x.message).join(' ')).toMatch(/not recorded.*nolicense@1\.0\.0|nolicense@1\.0\.0/);
  });
});

describe('claims', () => {
  it('catches an unqualified overclaim and allows the negated forms the project must write', () => {
    for (const bad of ['Audit storage is tamper-proof.', 'Delivery is exactly-once.', 'The system is compliant.', 'Outputs are certified.', 'It prevents all harm.', 'It is production-ready.', 'We guarantee this.', 'Shows a safety score.', 'Provides regulatory compliance.', 'It is SOC 2 ready.']) {
      expect(scanClaims('f.md', bad), bad).toHaveLength(1);
    }
    for (const ok of ['Audit storage is not tamper-proof.', 'It does not promise exactly-once provider execution.', 'There is no continuous or tamper-proof chain.', 'Nothing here is certified.', 'The reset cannot be called compliant.']) {
      expect(scanClaims('f.md', ok), ok).toEqual([]);
    }
  });
  it('a negation does not carry into the next sentence or the next line', () => {
    expect(scanClaims('f.md', 'It is not slow. It is tamper-proof.')).toHaveLength(1);
    expect(scanClaims('f.md', 'It is not fast\ntamper-proof storage')).toHaveLength(1);
  });
  it('reports the line, and skips fenced code', () => {
    expect(scanClaims('f.md', 'a\nb\nIt is certified.')[0]!.message).toMatch(/^line 3:/);
    expect(scanClaims('f.md', '```\nit is certified and tamper-proof\n```')).toEqual([]);
  });
  it('normalize ignores wrapping, quote markers, emphasis and curly quotes', () => {
    expect(normalize('> **Hello**\n> it’s “fine”')).toBe('hello it\'s "fine"');
  });
});


const MIT_T = 'MIT License\n\n<COPYRIGHT LINE(S) OF THE PACKAGE>\n\nPermission is hereby granted, free of charge, to any person obtaining a copy.';
const DATA: NoticeData = {
  collectedOn: 'test',
  packages: {
    'fastify@5.0.0': { copyright: ['Copyright (c) 2016 The Fastify team'], repository: 'https://github.com/fastify/fastify', text: 'T01' },
    'inner@1.0.0': { copyright: [], author: 'Ada Lovelace', text: 'T01' },
    'vitest@5.1.0': { copyright: ['Copyright (c) 2021 Vitest'], aggregate: true },
    'axe-core@4.0.0': { copyright: [], noFile: true, notice: true },
  },
  texts: { T01: { spdx: 'MIT', text: MIT_T } },
};

describe('notices: copyright lines, texts, coverage and the rendered rows', () => {
  it('recognizes a holder line and not prose or a license template blank', () => {
    for (const yes of ['Copyright (c) 2020 Foo Bar', 'Original code Copyright Julian Gruber <j@example.test>', 'MIT License & © Jared Wray', '(c) 2019 Someone', 'Copyright 2024 Justin Ridgewell']) expect(isCopyrightLine(yes), yes).toBe(true);
    for (const no of ['The above copyright notice and this permission notice shall be included', '(c) You must retain, in the Source form of any Derivative Works', 'Copyright [yyyy] [name of copyright owner]', 'THE COPYRIGHT HOLDERS AND CONTRIBUTORS BE LIABLE', 'copyright law', 'Redistributions must retain the above copyright']) expect(isCopyrightLine(no), no).toBe(false);
  });
  it('turns the holder lines of a license text into one placeholder, so texts that differ only in the holder are one text', () => {
    const a = templateOf('MIT License\n\nCopyright (c) 2020 Foo\nCopyright (c) 2021 Bar\n\nPermission is hereby granted.');
    const b = templateOf('MIT License\n\nCopyright (c) 1999 Someone Else\n\nPermission is hereby granted.');
    expect(a).toBe(b);
    expect(a).toContain('<COPYRIGHT LINE(S) OF THE PACKAGE>');
  });
  it('each row names the package, version, license, holder, text and upstream; fallbacks say what they are; the appendix holds the text', () => {
    const t = renderNotices(LOCK, DATA);
    expect(t).toMatch(/\| fastify \| 5\.0\.0 \| MIT \| Copyright \(c\) 2016 The Fastify team \| \[T01\]\(#t01\) \| \[npm\]\(https:\/\/www\.npmjs\.com\/package\/fastify\/v\/5\.0\.0\) · \[source\]\(https:\/\/github\.com\/fastify\/fastify\) \|/);
    expect(t).toContain('| inner | 1.0.0 | ISC | Ada Lovelace (named in package.json; the package states no copyright line) |');
    expect(t).toContain('aggregate file that also covers bundled packages; see upstream');
    expect(t).toMatch(/axe-core \| 4\.0\.0 \| MPL-2\.0 \| not stated by the package; see upstream \| no license file in the package; see upstream \| \[npm\].*NOTICE file: see upstream/); // no MPL text was collected, so it points upstream
    expect(t).toMatch(/<a id="t01"><\/a>\n### T01: MIT\n\nUsed by 2 packages/);
    expect(t).toContain('Permission is hereby granted, free of charge');
    expect(t.indexOf('| fastify |')).toBeLessThan(t.indexOf('## Development dependencies'));
    expect(t.indexOf('| vitest |')).toBeGreaterThan(t.indexOf('## Development dependencies'));
    expect(t.indexOf('## License texts')).toBeGreaterThan(t.indexOf('| vitest |'));
  });
  it('a package that was not collected points upstream and says why', () => {
    const lock: LockFile = { packages: { ...LOCK.packages, 'node_modules/@x/linux-x64': { version: '2.0.0', license: 'MIT', optional: true, resolved: 'https://x/l.tgz' } } };
    expect(renderNotices(lock, DATA)).toMatch(/@x\/linux-x64 \(optional\) \| 2\.0\.0 \| MIT \| not collected \(an optional build for another platform\); see upstream \| see upstream \| \[npm\]/);
    expect(dataCoverage(lock, DATA)).toEqual({ missing: [], stale: [] }); // an optional build may be left out
  });
  it('coverage: a package the data lacks is missing; data for a package the lock no longer has is stale', () => {
    const grown: LockFile = { packages: { ...LOCK.packages, 'node_modules/newdep': { version: '1.0.0', license: 'MIT', resolved: 'https://x/n.tgz' } } };
    expect(dataCoverage(grown, DATA).missing).toEqual(['newdep@1.0.0']);
    const data = { ...DATA, packages: { ...DATA.packages, 'gone@1.0.0': { copyright: [] } } };
    expect(dataCoverage(LOCK, data).stale).toEqual(['gone@1.0.0']);
  });
  it('docs:check fails when the data does not cover the lock, or the document does not match the data', () => {
    const f = (over: Record<string, string>) => run({ 'docs/THIRD_PARTY_NOTICES.md': renderNotices(LOCK, DATA), ...over });
    expect(f({ 'scripts/notices-data.json': JSON.stringify(DATA) })).toEqual([]);
    const lacking = { ...DATA, packages: { 'fastify@5.0.0': DATA.packages['fastify@5.0.0']! } };
    expect(f({ 'scripts/notices-data.json': JSON.stringify(lacking) }).map((x) => x.message).join(' ')).toMatch(/no copyright or license data for: .*vitest@5\.1\.0/);
    expect(rules(f({ 'scripts/notices-data.json': JSON.stringify({ ...DATA, texts: { T01: { spdx: 'MIT', text: 'changed' } } }) }))).toEqual(['notices']);
  });
});

describe('the third-party notices generator', () => {
  it('splits runtime from development, skips the project\'s own workspaces and links, and is deterministic', () => {
    const c = classify(LOCK);
    expect(c.runtime.map((p) => p.name)).toEqual(['fastify', 'inner']);
    expect(c.development.map((p) => `${p.name}:${p.license}`)).toEqual(['axe-core:MPL-2.0', 'vitest:MIT']);
    expect(c.unknownLicense).toEqual([]);
    expect(renderNotices(LOCK)).toBe(renderNotices(LOCK));
    const text = renderNotices(LOCK);
    expect(text).toMatch(/^## Runtime dependencies$/m);
    expect(text).toMatch(/^## Development dependencies$/m);
    expect(text.indexOf('| axe-core')).toBeGreaterThan(text.indexOf('## Development dependencies'));
    expect(text.indexOf('| fastify')).toBeLessThan(text.indexOf('## Development dependencies'));
    expect(text).toMatch(/Weak copyleft, development only/);
    expect(text).toMatch(/not a legal review/);
  });
});

describe('the repository\'s own documents', () => {
  it('pass docs:check (the LICENSE is still pending, so not --final)', () => {
    expect(checkDocs({ root: ROOT, final: false })).toEqual([]);
  });
  it('would fail the final check, only because D-LIC is open', () => {
    expect(checkDocs({ root: ROOT, final: true }).map((f) => `${f.rule}:${f.file}`)).toEqual(['license:LICENSE']);
  });
});
