// A strict parser for the small YAML subset render.yaml is written in, so the Blueprint test can assert the declared configuration without
// adding a YAML dependency. It REFUSES anything outside the subset instead of guessing. Within the subset it aims to read values the way a
// standard YAML parser does; for this render.yaml that was cross-checked once against PyYAML (identical structure), and that check is not
// repeated by the tests. It is not a general YAML implementation, not Render's Blueprint validation, and makes no claim about how Render
// parses the file.
//
// The subset: two-space-or-more block indentation with spaces only; `key: value` and `key:` + nested block; block sequences `- item` whose
// mapping items continue at the column after "- "; full-line and trailing ` #` comments; scalars that are double-quoted JSON strings, integers,
// `true`, `false`, the empty list `[]`, or plain strings. Refused: tabs, anchors, aliases, tags, flow collections other than `[]`, block
// scalars (| and >), single quotes, documents markers, duplicate keys, empty values, decimals, and every plain word YAML 1.1 reads as a
// boolean or null (yes/no/on/off/y/n/null/~ in any case), which must be quoted. No imports: Node can run this file directly.

export type YamlValue = string | number | boolean | YamlValue[] | { [key: string]: YamlValue };

interface Line {
  no: number;
  indent: number;
  text: string;
}

const KEY = /^([A-Za-z_][A-Za-z0-9_]*):(?: (.*))?$/;
const YAML11_SPECIAL = /^(y|n|yes|no|on|off|true|false|null|~)$/i;

function fail(no: number, why: string): never {
  throw new Error(`render.yaml line ${no}: ${why}`);
}

/** Drops a trailing ` #...` comment that is outside a double-quoted string. */
function stripComment(no: number, s: string): string {
  let inQuote = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuote && c === '\\') {
      i++;
      continue;
    }
    if (c === '"') inQuote = !inQuote;
    else if (!inQuote && c === '#' && (i === 0 || s[i - 1] === ' ')) return s.slice(0, i).trimEnd();
  }
  if (inQuote) fail(no, 'unterminated double-quoted string');
  return s.trimEnd();
}

function scalar(no: number, raw: string): YamlValue {
  const s = raw.trim();
  if (s === '') fail(no, 'empty value');
  if (s.startsWith('"')) {
    if (!s.endsWith('"') || s.length < 2) fail(no, 'a double-quoted string must end on the same line');
    try {
      return JSON.parse(s) as string;
    } catch {
      return fail(no, 'invalid double-quoted string');
    }
  }
  if (s === '[]') return [];
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?[0-9]+$/.test(s)) return Number(s);
  if (YAML11_SPECIAL.test(s)) fail(no, `"${s}" means a boolean or null to some YAML parsers; quote it`);
  if (/^-?[0-9]+\.[0-9]*$/.test(s) || /^\.[0-9]+$/.test(s)) fail(no, 'decimal numbers are outside the subset; quote it');
  if (/^[&*!|>'%@`{[\]]/.test(s)) fail(no, `"${s.slice(0, 20)}" starts with a character outside the subset`);
  if (s.startsWith('- ') || s === '-' || s.startsWith('? ')) fail(no, 'nested block indicators on one line are outside the subset');
  if (s.includes(': ') || s.endsWith(':')) fail(no, 'a plain value must not contain ": "; quote it');
  return s;
}

export function parseYamlSubset(text: string): YamlValue {
  const lines: Line[] = [];
  text.split('\n').forEach((raw, i) => {
    const no = i + 1;
    if (raw.includes('\t')) fail(no, 'tab characters are outside the subset');
    const body = stripComment(no, raw);
    if (body.trim() === '') return;
    if (/^(---|\.\.\.)(\s|$)/.test(body)) fail(no, 'document markers are outside the subset');
    const indent = body.length - body.trimStart().length;
    lines.push({ no, indent, text: body.trimStart() });
  });
  let pos = 0;
  const isItem = (l: Line) => l.text === '-' || l.text.startsWith('- ');

  function block(indent: number): YamlValue {
    const l = lines[pos];
    if (!l || l.indent !== indent) fail(l?.no ?? 0, 'expected a block');
    return isItem(l) ? sequence(indent) : mapping(indent);
  }

  function mapping(indent: number): { [key: string]: YamlValue } {
    const out: { [key: string]: YamlValue } = {};
    while (pos < lines.length) {
      const l = lines[pos]!;
      if (l.indent < indent) break;
      if (l.indent > indent) fail(l.no, 'unexpected indentation');
      if (isItem(l)) fail(l.no, 'a list item where a key was expected');
      const m = KEY.exec(l.text);
      if (!m) fail(l.no, 'expected "key: value" with a plain key');
      const key = m[1]!;
      if (Object.prototype.hasOwnProperty.call(out, key)) fail(l.no, `duplicate key "${key}"`);
      pos++;
      const rest = m[2];
      if (rest === undefined || rest.trim() === '') {
        const next = lines[pos];
        if (!next || next.indent <= indent) fail(l.no, `"${key}" has no value`);
        out[key] = block(next.indent);
      } else {
        out[key] = scalar(l.no, rest);
      }
    }
    return out;
  }

  function sequence(indent: number): YamlValue[] {
    const out: YamlValue[] = [];
    while (pos < lines.length) {
      const l = lines[pos]!;
      if (l.indent < indent) break;
      if (l.indent > indent) fail(l.no, 'unexpected indentation in a list');
      if (!isItem(l)) break;
      const content = l.text === '-' ? '' : l.text.slice(2);
      if (content.trim() === '') {
        pos++;
        const next = lines[pos];
        if (!next || next.indent <= indent) fail(l.no, 'empty list item');
        out.push(block(next.indent));
      } else if (KEY.test(content)) {
        // "- key: value" starts a mapping whose keys continue at the column of `key`.
        lines[pos] = { no: l.no, indent: indent + 2, text: content };
        out.push(mapping(indent + 2));
      } else {
        out.push(scalar(l.no, content));
        pos++;
      }
    }
    return out;
  }

  if (lines.length === 0) fail(0, 'empty document');
  if (lines[0]!.indent !== 0) fail(lines[0]!.no, 'the document must start at column 0');
  const doc = block(0);
  if (pos !== lines.length) fail(lines[pos]!.no, 'content after the document');
  return doc;
}
