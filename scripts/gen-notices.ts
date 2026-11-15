// `npm run notices` writes docs/THIRD_PARTY_NOTICES.md from package-lock.json. `npm run notices -- --check` only reports whether the committed file is current.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderNotices, type LockFile } from './notices-lib';

const root = fileURLToPath(new URL('..', import.meta.url));
const target = path.join(root, 'docs', 'THIRD_PARTY_NOTICES.md');
const text = renderNotices(JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as LockFile);
if (process.argv.includes('--check')) {
  const current = (() => { try { return readFileSync(target, 'utf8'); } catch { return ''; } })();
  if (current !== text) {
    console.error('docs/THIRD_PARTY_NOTICES.md is not current: run `npm run notices`');
    process.exit(1);
  }
  console.log('docs/THIRD_PARTY_NOTICES.md is current');
} else {
  writeFileSync(target, text);
  console.log(`wrote ${path.relative(root, target)}`);
}
