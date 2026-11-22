import { LIMITATIONS } from '@pgg/core/read-model';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LIMITATION_GROUPS, LIMITATION_HEADINGS, LiveExceptionNotices, OTHER_GROUP, groupLimitations } from './Limitations';
import { AuditEventsTable, AuditView, LimitationsView, PublicLimitationsView } from './Views';
import type { AuditEventDto } from './views-types';
// The Limitations and Audit search page redesign: every canonical limitation stays accounted for (mapped by id, shown exactly once, full text and source), and the audit results
// become a table that keeps the order, the values, the Timeline links and the existing filters.
const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, 'styles.css'), 'utf8');
const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;');
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

describe('Limitations: grouping and coverage', () => {
  it('every canonical id is mapped to exactly one group, and the map names no id that is not canonical', () => {
    const mapped = LIMITATION_GROUPS.flatMap((g) => g.ids);
    expect(new Set(mapped).size).toBe(mapped.length); // no duplicate
    expect([...mapped].sort()).toEqual(LIMITATIONS.map((l) => l.id).sort()); // no omission, no stale id
  });
  it('grouping returns every canonical statement exactly once, unchanged, in canonical order within its group; nothing falls into the fallback group', () => {
    const groups = groupLimitations(LIMITATIONS);
    const flat = groups.flatMap((g) => g.entries);
    expect(flat).toHaveLength(LIMITATIONS.length);
    for (const l of LIMITATIONS) expect(flat.filter((x) => x === l), l.id).toHaveLength(1);
    for (const { entries } of groups) expect(entries.map((e) => LIMITATIONS.indexOf(e))).toEqual(entries.map((e) => LIMITATIONS.indexOf(e)).sort((a, b) => a - b));
    expect(groups.map((g) => g.group.id)).not.toContain(OTHER_GROUP.id);
    expect(groups.map((g) => g.group.title)).toEqual(['Scope and registered inventory', 'Execution, delivery and retries', 'Monitoring and governance decisions', 'Audit, storage and retention', 'Simulation and costs']);
  });
  it('a statement with an unknown id is still shown, in the "Other limitations" group', () => {
    const extra = { id: 'new-statement', text: 'A new statement.', source: 'R99' };
    const groups = groupLimitations([...LIMITATIONS, extra]);
    expect(groups.at(-1)).toEqual({ group: OTHER_GROUP, entries: [extra] });
    expect(groups.flatMap((g) => g.entries)).toHaveLength(LIMITATIONS.length + 1);
  });
  it('every statement has a short heading, and no heading adds a claim the statements deny or soften', () => {
    for (const l of LIMITATIONS) expect(LIMITATION_HEADINGS[l.id], l.id).toBeTruthy();
    for (const h of Object.values(LIMITATION_HEADINGS)) expect(h).not.toMatch(/complian|certif|tamper|exactly.once|production|guarantee|secure|safe|prevent/i);
  });
});

describe('Limitations: the pages', () => {
  it('the public page shows every full statement and its source exactly once, in topic cards with an icon and a heading, the static-list note, and no live notice', () => {
    const html = renderToStaticMarkup(createElement(PublicLimitationsView));
    for (const l of LIMITATIONS) {
      expect(count(html, `<p class="lim-text">${esc(l.text)}</p>`), l.id).toBe(1);
      expect(count(html, `<p class="lim-text">${esc(l.text)}</p><p class="lim-source"><span class="lim-source-label">Source</span> ${esc(l.source)}</p></li>`), `${l.id}: text with its own source`).toBe(1);
      expect(count(html, `<h3>${esc(LIMITATION_HEADINGS[l.id]!)}</h3>`), l.id).toBe(1);
    }
    expect(count(html, 'class="lim-item"')).toBe(LIMITATIONS.length);
    // One section per group, in a single flow without card chrome; each has its heading (h2) with its icon, then the list of its statements.
    expect(count(html, '<section class="lim-group" aria-labelledby="lim-g-')).toBe(LIMITATION_GROUPS.length);
    expect(html).not.toContain('class="panel lim-group"');
    expect(count(html, 'class="lim-section-title"><svg class="icon lim-section-icon"')).toBe(LIMITATION_GROUPS.length);
    expect(html).toContain('<h1 id="lim-h">Limitations</h1>');
    expect(html).toContain('This public list is static. Exception notices derived from the live demonstration environment are shown only after you sign in.');
    expect(html).not.toContain('Known exception.');
    expect(html).not.toContain('Live exception notices');
    expect(html).not.toMatch(/<details|\shidden[=\s>]|aria-expanded/); // nothing collapsed (the decorative icons' aria-hidden is not a hidden attribute)
  });
  it('the signed-in page starts with the introduction and a loading state, without the public static-list note', () => {
    const html = renderToStaticMarkup(createElement(LimitationsView));
    expect(html).toContain('<h1 id="lim-h">Limitations</h1>');
    expect(html).toContain('It enforces configured policy for the Supported Integration; it does not certify anything.');
    expect(html).toContain('Loading…');
    expect(html).not.toContain('This public list is static.');
  });
  it('live exception notices get their own labelled panel only when there is one; none means no panel and no "no issues" claim', () => {
    expect(renderToStaticMarkup(createElement(LiveExceptionNotices, { notices: [] }))).toBe('');
    const html = renderToStaticMarkup(createElement(LiveExceptionNotices, { notices: [{ id: 'ex-1', text: 'A notice text.' }] }));
    expect(html).toMatch(/^<section class="panel lim-live" aria-labelledby="lim-live-h"><h2 id="lim-live-h"/);
    expect(html).toContain('Live exception notices');
    expect(html).toContain('<p class="notice" role="note"><strong>Known exception.</strong> A notice text.</p>');
  });
  it('the static groups are one reading flow (no multi-column layout in the Limitations rules), and long sources wrap (layout itself is verified in the browser)', () => {
    const limRules = css.split('\n').filter((l) => /^\s*\.lim-/.test(l));
    expect(limRules.length).toBeGreaterThan(5);
    for (const rule of limRules) expect(rule, rule).not.toMatch(/(^|[\s;{])columns:|column-count|column-width/);
    expect(css).toMatch(/\.lim-source \{[^}]*overflow-wrap: anywhere;/);
  });
});

const ev = (o: Partial<AuditEventDto>): AuditEventDto => ({ seq: '1', eventId: 'e', ts: '2026-11-21T22:15:03.000Z', actorId: 'policy-engine', actorType: 'SYSTEM', action: 'POLICY_EVALUATED', resourceType: 'request', resourceId: 'r', requestId: null, decision: null, reasonCode: null, policyVersion: null, summary: null, ...o });

describe('Audit search: the results table', () => {
  const events = [
    ev({ seq: '24', eventId: 'a', action: 'APPROVAL_TASK_CREATED', decision: 'REQUIRE_APPROVAL', requestId: 'req-1' }),
    ev({ seq: '15', eventId: 'b', decision: 'DENY', reasonCode: 'DATASET_ACCESS_NOT_APPROVED', requestId: 'req-2' }),
    ev({ seq: '14', eventId: 'c', action: 'ACTION_REQUESTED', actorType: 'AGENT', actorId: '00000000-0000-4000-8000-00000000abcd', requestId: 'req-2' }),
    ev({ seq: '9', eventId: 'd', action: 'ENVIRONMENT_SEEDED', decision: 'ALLOW' }),
  ];
  const html = renderToStaticMarkup(createElement(AuditEventsTable, { events }));
  const rows = [...html.matchAll(/<tr>(<td.*?)<\/tr>/g)].map((m) => m[1]!);
  it('is a table named "Audit events" inside its own scroll container, with one column per field and no list ordinal', () => {
    expect(html).toMatch(/^<div class="table-scroll"><table class="audit-table" aria-label="Audit events"><thead><tr>/);
    expect([...html.matchAll(/<th scope="col">([^<]+)<\/th>/g)].map((m) => m[1])).toEqual(['Sequence', 'Time', 'Event', 'Actor', 'Decision', 'Reason code', 'Timeline']);
    expect(html).not.toMatch(/<ol|<li/);
  });
  it('keeps the server order and shows each value in full: sequence, time, event, actor type and full ID, decision as text, reason code, Timeline link', () => {
    expect(rows.map((r) => /<td class="audit-seq">(\d+)<\/td>/.exec(r)?.[1])).toEqual(['24', '15', '14', '9']);
    expect(rows[0]).toContain('<time dateTime="2026-11-21T22:15:03.000Z">');
    expect(rows[0]).toContain('<td class="audit-action"><span>APPROVAL_<wbr/></span><span>TASK_<wbr/></span><span>CREATED</span></td>');
    expect(rows[0].replace(/<[^>]+>/g, '')).toContain('APPROVAL_TASK_CREATED'); // the text is unchanged
    expect(rows[2]).toContain('<span class="actor-type">Agent</span><span class="actor-id">00000000-0000-4000-8000-00000000abcd</span>');
    expect(rows[1]).toMatch(/<code><span>DATASET_<wbr\/><\/span>.*<\/code>/);
    expect(rows[1].replace(/<[^>]+>/g, '')).toContain('DATASET_ACCESS_NOT_APPROVED');
    expect(rows[0]).toContain('<a href="#/requests/req-1">Timeline</a>');
    expect(rows[1]).toContain('<a href="#/requests/req-2">Timeline</a>');
    expect(rows[3]).not.toContain('<a ');
  });
  it('decisions are text badges (ALLOW, DENY, REQUIRE_APPROVAL), an absent decision is neutral text', () => {
    expect(rows[0]).toContain('<span class="badge badge-warn">REQUIRE_APPROVAL</span>');
    expect(rows[1]).toContain('<span class="badge badge-bad">DENY</span>');
    expect(rows[3]).toContain('<span class="badge badge-good">ALLOW</span>');
    expect(rows[2]).toContain('<td><span class="muted">None</span></td>');
    expect(rows[2]).not.toContain('badge');
  });
  it('the search form keeps its fields, values and options, inside a labelled search panel', () => {
    const page = renderToStaticMarkup(createElement(AuditView, { query: new URLSearchParams('request_id=r1&action=A&decision=DENY&reason_code=X&agent_id=g') }));
    expect(page).toContain('<section class="panel search-panel" aria-labelledby="audit-search-h"><h2 id="audit-search-h" class="search-panel-title">');
    expect(page).toContain('Search audit events');
    expect(page).toContain('<form class="gov-form form-grid" aria-label="Audit search">');
    for (const [name, value] of [['request_id', 'r1'], ['action', 'A'], ['reason_code', 'X']]) expect(page).toMatch(new RegExp(`<input [^>]*name="${name}" value="${value}"`));
    expect([...page.matchAll(/<option[^>]*>([^<]+)<\/option>/g)].map((m) => m[1])).toEqual(['Any', 'ALLOW', 'DENY', 'REQUIRE_APPROVAL', 'UNKNOWN_OR_INCOMPLETE']);
    expect(page).toMatch(/<option value="DENY" selected="">DENY<\/option>|<option selected="">DENY<\/option>/);
    expect(page).toContain('<button type="submit">Search</button>');
    expect(page).toContain('Filtered to one agent.');
    expect(page).toContain('Loading…');
  });
});
