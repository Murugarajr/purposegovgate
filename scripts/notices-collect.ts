// Collects, from the INSTALLED packages, what THIRD_PARTY_NOTICES.md needs beyond the lock file: each package's copyright line(s), the text of its license file, and where its source lives. The result is
// committed as scripts/notices-data.json, so the generated document does not depend on which machine renders it (the lock file lists optional platform builds that are installed only on matching
// machines; those get an upstream pointer, not a copied text). `npm run notices -- --collect` refreshes the data after a dependency change.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { LockFile } from './notices-lib';

export interface PkgNotice {
  /** Copyright line(s) found in the package's own license file, with e-mail addresses removed (the holder's name is what a notice needs). */
  copyright: string[];
  /** The `author` of package.json, used only when the license file has no copyright line. */
  author?: string;
  /** Source repository, cleaned to an https URL. */
  repository?: string;
  /** Id of the license text in `texts` that the package's own license file matches (its copyright lines replaced by a placeholder). */
  text?: string;
  /** The package's license file is an aggregate that also covers bundled packages; it is not copied (see upstream). */
  aggregate?: boolean;
  /** The package ships no license file; its license is declared in package.json only. */
  noFile?: boolean;
  /** The package ships a NOTICE file (Apache-2.0 asks that it travels with a redistributed copy). It is not reproduced. */
  notice?: boolean;
}
export interface NoticeData {
  /** For the reader: where the data was collected. Never used by the renderer. */
  collectedOn: string;
  packages: Record<string, PkgNotice>;
  texts: Record<string, { spdx: string; text: string }>;
}
export const PLACEHOLDER = '<COPYRIGHT LINE(S) OF THE PACKAGE>';
const NOT_A_HOLDER = /copyright (notice|holders?|owner|statement|license|and related|law)|\[yyyy\]|<year>|name of copyright owner|copyright\s*\(c\)\s*<|^\s*copyright$/i;
/** A line that names a copyright holder (as opposed to prose about copyright or a license template's blank). */
export const isCopyrightLine = (line: string): boolean =>
  /(?:^|\s)(?:(?:[Cc]opyright|COPYRIGHT)\s*(?:\([cC]\)|©)?|©|\([cC]\)(?=\s*\d{4}))\s*(?:\d{4}|[A-Z][a-z])/.test(line) && !NOT_A_HOLDER.test(line) && line.trim().length > 12;

/** A license file longer than this is an aggregate (Vite, Vitest) and is pointed to rather than copied. */
const MAX_TEXT = 20_000;
const LICENSE_FILE = /^(licen[sc]e|copying)(\.[a-z]+)?$/i;
const cleanRepo = (r: unknown): string | undefined => {
  const raw = typeof r === 'string' ? r : (r as { url?: string } | undefined)?.url;
  if (!raw) return undefined;
  const u = raw.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/^ssh:\/\/git@/, 'https://').replace(/\.git$/, '').replace(/^github:/, 'https://github.com/');
  if (/^[\w.-]+\/[\w.-]+$/.test(u)) return `https://github.com/${u}`;
  return /^https:\/\//.test(u) ? u : undefined;
};
const nameOf = (a: unknown): string | undefined => {
  const raw = typeof a === 'string' ? a : (a as { name?: string; organization?: string } | undefined);
  const name = typeof raw === 'string' ? raw : raw?.organization ?? raw?.name;
  return name?.replace(/\s*[<(].*$/, '').trim() || undefined;
};
/** Who package.json names: the author, else the first contributor, else the first maintainer. */
const authorOf = (j: { author?: unknown; contributors?: unknown[]; maintainers?: unknown[] }): string | undefined => nameOf(j.author) ?? nameOf(j.contributors?.[0]) ?? nameOf(j.maintainers?.[0]);
/** The license text with every copyright line replaced by one placeholder, so that packages differing only in their holder share one text. */
export function templateOf(text: string): string {
  const out: string[] = [];
  for (const line of text.replace(/\r\n/g, '\n').trimEnd().split('\n')) {
    if (isCopyrightLine(line)) {
      if (out[out.length - 1] !== PLACEHOLDER) out.push(PLACEHOLDER);
    } else out.push(line.replace(/\s+$/, ''));
  }
  return out.join('\n');
}
const groupKey = (spdx: string, template: string) => createHash('sha256').update(`${spdx}\n${template.replace(/\s+/g, ' ').trim().toLowerCase()}`).digest('hex');

export function collectNotices(lock: LockFile, root: string): NoticeData {
  const packages: NoticeData['packages'] = {};
  const groups = new Map<string, { spdx: string; text: string; count: number }>();
  for (const [key, e] of Object.entries(lock.packages)) {
    if (!key.includes('node_modules/') || e.link || !e.resolved) continue;
    const dir = path.join(root, key);
    if (!existsSync(path.join(dir, 'package.json'))) continue; // an optional build for another platform: pointer only
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const id = `${name}@${e.version}`;
    if (packages[id]) continue;
    const pkgJson = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { author?: unknown; contributors?: unknown[]; maintainers?: unknown[]; repository?: unknown };
    const spdx = typeof e.license === 'string' ? e.license : e.license?.type ?? 'UNKNOWN';
    const files = readdirSync(dir);
    const licFile = files.find((f) => LICENSE_FILE.test(f));
    const entry: PkgNotice = { copyright: [] };
    const repository = cleanRepo(pkgJson.repository);
    if (repository) entry.repository = repository;
    if (files.some((f) => /^notice(\.[a-z]+)?$/i.test(f))) entry.notice = true;
    if (!licFile) entry.noFile = true;
    else {
      const text = readFileSync(path.join(dir, licFile), 'utf8');
      entry.copyright = [...new Set(text.replace(/\r\n/g, '\n').split('\n').filter(isCopyrightLine).map((l) => l.trim().replace(/\s*[<(][^<>()\s]+@[^<>()\s]+[>)]/g, '').replace(/\s+/g, ' ').slice(0, 220)))].slice(0, 4);
      const template = templateOf(text);
      if (template.length > MAX_TEXT) {
        entry.aggregate = true; // a file that also carries the licenses of bundled packages: pointed to, not copied
        entry.copyright = entry.copyright.slice(0, 1); // the package's own line; the rest belong to what it bundles
      } else {
        const k = groupKey(spdx, template);
        const g = groups.get(k) ?? { spdx, text: template, count: 0 };
        g.count += 1;
        groups.set(k, g);
        entry.text = k;
      }
    }
    if (entry.copyright.length === 0) {
      const author = authorOf(pkgJson);
      if (author) entry.author = author;
    }
    packages[id] = entry;
  }
  // Stable text ids: by license, then by how many packages share the text (most first), then by content.
  const ordered = [...groups.entries()].sort((a, b) => a[1].spdx.localeCompare(b[1].spdx) || b[1].count - a[1].count || a[0].localeCompare(b[0]));
  const idOf = new Map(ordered.map(([k], i) => [k, `T${String(i + 1).padStart(2, '0')}`]));
  for (const p of Object.values(packages)) if (p.text) p.text = idOf.get(p.text)!;
  const texts: NoticeData['texts'] = {};
  for (const [k, g] of ordered) texts[idOf.get(k)!] = { spdx: g.spdx, text: g.text };
  return { collectedOn: `${process.platform}-${process.arch}, node ${process.version}`, packages: Object.fromEntries(Object.entries(packages).sort(([a], [b]) => a.localeCompare(b))), texts };
}
