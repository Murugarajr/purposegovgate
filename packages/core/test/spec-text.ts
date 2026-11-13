import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REQ = fileURLToPath(new URL('../../../.kiro/specs/purposegovgate-mvp/requirements.md', import.meta.url));

export function requirementsText(): string {
  return readFileSync(REQ, 'utf8');
}

/** Returns the text of criterion `n` of requirement `r`. */
export function criterion(r: number, n: number): string {
  const text = requirementsText();
  const start = text.indexOf(`### Requirement ${r}: `);
  const next = text.indexOf('\n### Requirement ', start + 1);
  const block = text.slice(start, next === -1 ? undefined : next);
  const m = new RegExp(`^${n}\\. (.+)$`, 'm').exec(block.split('#### Acceptance Criteria')[1] ?? '');
  if (!m) throw new Error(`criterion ${r}.${n} not found`);
  return m[1]!;
}

/** All ALL_CAPS identifiers in the text, in order. */
export const identifiers = (s: string): string[] => s.match(/\b[A-Z]{2,}(?:_[A-Z]+)+\b/g) ?? [];
