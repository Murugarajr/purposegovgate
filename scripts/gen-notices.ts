// `npm run notices` writes docs/THIRD_PARTY_NOTICES.md from package-lock.json and scripts/notices-data.json.
//   --collect   first re-reads the copyright lines, license texts and repositories from the INSTALLED packages (run `npm ci` first) and rewrites scripts/notices-data.json.
//   --check     only reports whether the committed document is current.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectNotices, type NoticeData } from './notices-collect';
import { renderNotices, type LockFile } from './notices-lib';

const root = fileURLToPath(new URL('..', import.meta.url));
const target = path.join(root, 'docs', 'THIRD_PARTY_NOTICES.md');
const dataFile = path.join(root, 'scripts', 'notices-data.json');
const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as LockFile;
if (process.argv.includes('--collect')) {
  writeFileSync(dataFile, `${JSON.stringify(collectNotices(lock, root), null, 1)}\n`);
  console.log(`wrote ${path.relative(root, dataFile)}`);
}
const data = existsSync(dataFile) ? (JSON.parse(readFileSync(dataFile, 'utf8')) as NoticeData) : undefined;
const text = renderNotices(lock, data);
if (process.argv.includes('--check')) {
  const current = existsSync(target) ? readFileSync(target, 'utf8') : '';
  if (current !== text) {
    console.error('docs/THIRD_PARTY_NOTICES.md is not current: run `npm run notices`');
    process.exit(1);
  }
  console.log('docs/THIRD_PARTY_NOTICES.md is current');
} else {
  writeFileSync(target, text);
  console.log(`wrote ${path.relative(root, target)}`);
}
