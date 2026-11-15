// THIRD_PARTY_NOTICES.md is GENERATED from package-lock.json (name, version, SPDX license, runtime or development) and scripts/notices-data.json (copyright lines, license texts and source repositories
// collected from the installed packages by `npm run notices -- --collect`). It is never typed by hand, so it cannot drift from what is installed. `docs:check` regenerates it in memory and fails when
// the committed file differs, when the lock file has a package the data does not cover, or when the data holds a package the lock file no longer has.
import type { NoticeData, PkgNotice } from './notices-collect';

interface LockEntry {
  version?: string;
  license?: string | { type?: string };
  dev?: boolean;
  devOptional?: boolean;
  optional?: boolean;
  link?: boolean;
  resolved?: string;
}
export interface LockFile {
  packages: Record<string, LockEntry>;
}
export interface Pkg {
  name: string;
  version: string;
  license: string;
  optional: boolean;
}

/** The licenses accepted without review in the RUNTIME section. Anything else in it fails docs:check until a person has looked at it. */
export const PERMISSIVE_RUNTIME = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'BlueOak-1.0.0']);

const nameOf = (key: string) => key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);

/** The third-party packages of the lock file, split into those reachable from production dependencies and those reachable only from development dependencies. The project's own workspaces are not listed. */
export function classify(lock: LockFile): { runtime: Pkg[]; development: Pkg[]; unknownLicense: string[] } {
  const runtime: Pkg[] = [];
  const development: Pkg[] = [];
  const unknownLicense: string[] = [];
  const seen = new Set<string>();
  for (const [key, e] of Object.entries(lock.packages)) {
    if (key === '' || e.link || !e.resolved || !key.includes('node_modules/')) continue; // the root, a workspace, or a link to one
    const lic = typeof e.license === 'string' ? e.license : e.license?.type;
    const name = nameOf(key);
    const id = `${name}@${e.version}@${e.dev || e.devOptional ? 'dev' : 'runtime'}`;
    if (seen.has(id)) continue; // the same version installed at two places is one entry
    seen.add(id);
    if (!lic) unknownLicense.push(`${name}@${e.version ?? '?'}`);
    const pkg: Pkg = { name, version: e.version ?? '?', license: lic ?? 'NOT RECORDED', optional: !!e.optional };
    (e.dev || e.devOptional ? development : runtime).push(pkg);
  }
  const order = (a: Pkg, b: Pkg) => (a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name));
  return { runtime: runtime.sort(order), development: development.sort(order), unknownLicense: unknownLicense.sort() };
}

/** Every `name@version` of the lock file's third-party packages that the data should cover, and the optional ones it may leave out. */
export function dataCoverage(lock: LockFile, data: NoticeData): { missing: string[]; stale: string[] } {
  const { runtime, development } = classify(lock);
  const all = [...runtime, ...development];
  const wanted = new Set(all.map((p) => `${p.name}@${p.version}`));
  const missing = [...new Set(all.filter((p) => !p.optional && !data.packages[`${p.name}@${p.version}`]).map((p) => `${p.name}@${p.version}`))].sort();
  const stale = Object.keys(data.packages).filter((k) => !wanted.has(k)).sort();
  return { missing, stale };
}

const tally = (pkgs: Pkg[]) => {
  const m = new Map<string, number>();
  for (const p of pkgs) m.set(p.license, (m.get(p.license) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const anchor = (id: string) => id.toLowerCase();

interface Row {
  copyright: string;
  text: string;
  upstream: string;
  kind: 'line' | 'author' | 'none' | 'uncollected';
}
function rowOf(p: Pkg, data: NoticeData | undefined, standard: Map<string, string>): Row {
  const e: PkgNotice | undefined = data?.packages[`${p.name}@${p.version}`];
  const npm = `[npm](https://www.npmjs.com/package/${p.name}/v/${p.version})`;
  const upstream = [npm, e?.repository ? `[source](${e.repository})` : '', e?.notice ? 'NOTICE file: see upstream' : ''].filter(Boolean).join(' · ');
  if (!e) return { copyright: p.optional ? 'not collected (an optional build for another platform); see upstream' : 'not collected (no data for this package: run `npm run notices -- --collect`); see upstream', text: 'see upstream', upstream, kind: 'uncollected' };
  let text: string;
  if (e.text) text = `[${e.text}](#${anchor(e.text)})`;
  else if (e.aggregate) text = 'aggregate file that also covers bundled packages; see upstream';
  else if (e.noFile) {
    const std = standard.get(p.license);
    text = std ? `no license file in the package; standard ${p.license} text [${std}](#${anchor(std)})` : 'no license file in the package; see upstream';
  } else text = 'see upstream';
  if (e.copyright.length) return { copyright: e.copyright.map(cell).join('<br>'), text, upstream, kind: 'line' };
  if (e.author) return { copyright: `${cell(e.author)} (named in package.json; the package states no copyright line)`, text, upstream, kind: 'author' };
  return { copyright: 'not stated by the package; see upstream', text, upstream, kind: 'none' };
}

/** The whole document. Deterministic: the same lock file and data always give the same text. */
export function renderNotices(lock: LockFile, data?: NoticeData): string {
  const { runtime, development, unknownLicense } = classify(lock);
  const copyleft = development.filter((p) => !PERMISSIVE_RUNTIME.has(p.license));
  // For a package that ships no license file: the first (most widely shared) text of its declared license.
  const standard = new Map<string, string>();
  for (const [id, t] of Object.entries(data?.texts ?? {})) if (!standard.has(t.spdx)) standard.set(t.spdx, id);
  const all = [...runtime, ...development];
  const rows = new Map(all.map((p) => [`${p.name}@${p.version}`, rowOf(p, data, standard)]));
  const kinds = (pkgs: Pkg[]) => {
    const k = { line: 0, author: 0, none: 0, uncollected: 0 };
    for (const p of pkgs) k[rows.get(`${p.name}@${p.version}`)!.kind] += 1;
    return `${k.line} state a copyright line in their license file, ${k.author} name only an author in package.json, ${k.none} state no holder, ${k.uncollected} were not collected (optional platform builds that were not installed where this file was collected).`;
  };
  const section = (title: string, intro: string, pkgs: Pkg[]) => [
    `## ${title}`,
    '',
    intro,
    '',
    `${pkgs.length} packages. By license: ${tally(pkgs).map(([l, n]) => `${l} ${n}`).join(', ') || 'none'}. ${kinds(pkgs)}`,
    '',
    '| Package | Version | License | Copyright holder | License text | Upstream |',
    '|---|---|---|---|---|---|',
    ...pkgs.map((p) => {
      const r = rows.get(`${p.name}@${p.version}`)!;
      return `| ${cell(p.name)}${p.optional ? ' (optional)' : ''} | ${p.version} | ${p.license} | ${r.copyright} | ${r.text} | ${r.upstream} |`;
    }),
    '',
  ];
  const used = new Map<string, number>();
  for (const p of all) {
    const e = data?.packages[`${p.name}@${p.version}`];
    if (e?.text) used.set(e.text, (used.get(e.text) ?? 0) + 1);
  }
  const textIds = Object.keys(data?.texts ?? {}).sort();
  const noticeRuntime = runtime.filter((p) => data?.packages[`${p.name}@${p.version}`]?.notice).map((p) => p.name);
  return [
    '# Third-party software notices',
    '',
    '<!-- Generated by `npm run notices` from package-lock.json and scripts/notices-data.json. Do not edit by hand: `npm run docs:check` regenerates it and fails when this file differs. -->',
    '',
    'Every third-party package in `package-lock.json`, in two sections: packages reachable from production dependencies, and packages reachable only from development dependencies. For each package: name, version, the SPDX license identifier the lock file records, the copyright holder, the license text, and where its source is. The project\'s own license has not been chosen (see README, "License").',
    '',
    '**How to read a row.** *Copyright holder* is taken from the copyright line(s) in the package\'s own license file; where there is none it names the author, contributor or maintainer that package.json gives, and says so; where the package says nothing, it says that. *License text* points to the text in "License texts" below: the package\'s own license file with its copyright line(s) replaced by `<COPYRIGHT LINE(S) OF THE PACKAGE>`, which is the row\'s *Copyright holder*. A package that ships no license file points to the standard text of its declared license. Two large aggregate license files (Vite and Vitest, which also reproduce the licenses of what they bundle) and every package that was not installed where this was collected are pointed to upstream instead of copied. *Upstream* is the package\'s page on npm for exactly that version and, when package.json names one, its source repository.',
    '',
    `**What this file is not.** It is not a legal review, a vulnerability scan or an SBOM. Apache-2.0 asks that a NOTICE file travel with a redistributed copy: the packages that ship one are marked, and their NOTICE files are not reproduced (${noticeRuntime.length ? `runtime packages among them: ${noticeRuntime.join(', ')}` : 'all of them are development tools'}). MPL-2.0 packages ${runtime.some((p) => p.license === 'MPL-2.0') ? 'include runtime packages' : 'are development tools and are not redistributed with the project or its container image'}; their source is at the repository linked in their row.`,
    '',
    ...(copyleft.length
      ? [`**Weak copyleft, development only.** ${copyleft.length} development packages are not under a permissive license (${[...new Set(copyleft.map((p) => p.license))].join(', ')}), for example ${[...new Set(copyleft.map((p) => p.name).filter((n) => !/-(darwin|linux|win32|freebsd|android)-/.test(n)))].slice(0, 4).join(', ')}. They are used to test and build; none is in the runtime section or in the container image's production dependencies.`, '']
      : []),
    ...(unknownLicense.length ? [`**License not recorded in the lock file:** ${unknownLicense.join(', ')}. Check each package's own license file.`, ''] : []),
    ...section('Runtime dependencies', 'Reachable from the production dependencies of the server, the agent, the MCP server and the web application. Packages marked optional are platform-specific builds that npm installs only where they apply.', runtime),
    ...section('Development dependencies', 'Used to build, test, lint and check the project. Not part of the production dependency tree.', development),
    '## License texts',
    '',
    ...(textIds.length
      ? textIds.flatMap((id) => {
          const t = data!.texts[id]!;
          return [`<a id="${anchor(id)}"></a>`, `### ${id}: ${t.spdx}`, '', `Used by ${used.get(id) ?? 0} package${used.get(id) === 1 ? '' : 's'}. Each package's own copyright line(s) are in its row above.`, '', '````text', t.text, '````', ''];
        })
      : ['No license texts were collected.', '']),
  ].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd().concat('\n');
}
