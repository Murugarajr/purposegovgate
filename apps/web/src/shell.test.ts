import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RequestSummary, SessionBody } from './api';
import { RequestsTable } from './App';
import { AppShell, navGroups } from './Shell';
// UI integration, slice 1: the shell keeps what the earlier header had (route names, role gating, the plain link names the tests and screen readers rely on, the skip-link order) and the new
// tokens keep the contrast the design requires. The browser checks are in e2e/ui-shell.spec.ts and e2e/U-01.a11y.spec.ts.
const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, 'styles.css'), 'utf8');
const token = (name: string): string => {
  const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  if (!m) throw new Error(`token --${name} not found`);
  return m[1]!;
};
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const labels = (roles: string[]) => navGroups(roles).flatMap((g) => g.items.map((i) => i.label));
const session = (roles: string[]): SessionBody => ({ account: { id: 'a', username: 'u', displayName: 'Demo Person (synthetic)', roles }, csrfToken: 't', environmentGeneration: null, maintenance: false });
const render = (roles: string[], route = '/dashboard') => renderToStaticMarkup(createElement(AppShell, { route, session: session(roles), onSignOut: () => undefined, children: createElement('p', null, 'page') }));

describe('navigation: the same links, names and gating as before', () => {
  it('a person with no special role sees the plain views and neither Governance nor Monitoring', () => {
    expect(labels([])).toEqual(['Dashboard', 'Approvals', 'Requests', 'Audit search', 'Limitations', 'Demo console', 'Outbox', 'About us', 'Contact']);
  });
  it('an Administrator sees every view', () => {
    expect(labels(['Administrator'])).toEqual(['Dashboard', 'Approvals', 'Governance', 'Requests', 'Audit search', 'Monitoring', 'Limitations', 'Demo console', 'Outbox', 'About us', 'Contact']);
  });
  it('the Auditor sees Monitoring but not Governance; the governance roles see both', () => {
    expect(labels(['Auditor'])).toContain('Monitoring');
    expect(labels(['Auditor'])).not.toContain('Governance');
    for (const r of ['Reviewer', 'Security Owner', 'Business Owner', 'Data Owner', 'Legal Owner']) expect(labels([r]), r).toEqual(expect.arrayContaining(['Governance', 'Monitoring']));
  });
  it('every link is a same-origin hash route the application already handles, and none repeats', () => {
    const known = ['#/dashboard', '#/demo', '#/approvals', '#/governance', '#/requests', '#/audit', '#/monitoring', '#/limitations', '#/outbox', '#/about', '#/contact'];
    const hrefs = navGroups(['Administrator']).flatMap((g) => g.items.map((i) => i.href));
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const h of hrefs) expect(known, h).toContain(h);
  });
  it('the current page is marked by route, and the Demo console for #/demo and its signed-in alias #/', () => {
    const items = navGroups(['Administrator']).flatMap((g) => g.items);
    const current = (route: string) => items.filter((i) => i.active(route)).map((i) => i.label);
    expect(current('/dashboard')).toEqual(['Dashboard']);
    expect(current('/')).toEqual(['Demo console']);
    expect(current('/demo')).toEqual(['Demo console']);
    expect(current('/requests/0190a5c0-0000-7000-8000-000000000001')).toEqual(['Requests']);
    expect(current('/approvals')).toEqual(['Approvals']);
  });
});

describe('the shell markup', () => {
  const html = render(['Administrator']);
  it('keeps the Main navigation landmark, the focus target for the skip link, and header, then navigation, then page in the document', () => {
    expect(html).toContain('<nav aria-label="Main">');
    expect(html).toMatch(/<main id="main" tabindex="-1"[^>]*>/);
    expect(html.indexOf('<header')).toBeLessThan(html.indexOf('<nav aria-label="Main">'));
    expect(html.indexOf('<nav aria-label="Main">')).toBeLessThan(html.indexOf('<main'));
  });
  it('marks exactly one current page, and the themed hints are hidden from assistive technology so a link keeps its plain name', () => {
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    const hints = html.match(/<span class="nav-hint"[^>]*>/g) ?? [];
    expect(hints.length).toBeGreaterThan(0);
    for (const h of hints) expect(h).toContain('aria-hidden="true"');
    const names = [...html.matchAll(/<a href="#\/[^"]*"[^>]*>(.*?)<\/a>/g)].map((m) => m[1]!.replace(/<span class="nav-hint"[^>]*>.*?<\/span>/g, '').replace(/<[^>]+>/g, ''));
    for (const l of labels(['Administrator'])) expect(names, l).toContain(l);
  });
  it('adds no inline style, no external address, and no link whose name could be mistaken for another view', () => {
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/href="https?:/);
    const linkNames = [...html.matchAll(/<a [^>]*>(.*?)<\/a>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ''));
    for (const word of ['Requests', 'Approvals', 'Governance', 'Demo console']) expect(linkNames.filter((n) => n.toLowerCase().includes(word.toLowerCase())), word).toHaveLength(1);
  });
  it('shows the signed-in name and a Sign out button, and the Open demo link goes to the real console at #/demo', () => {
    expect(html).toContain('Demo Person (synthetic)');
    expect(html).toContain('>Sign out</button>');
    expect(html).toMatch(/<a class="btn btn-primary btn-small" href="#\/demo">Open demo<\/a>/);
  });
});

describe('the new colours and the slice itself', () => {
  it('sidebar text, the current-page background and the accent meet 4.5:1', () => {
    for (const bg of ['sidebar', 'sidebar-active']) for (const fg of ['text', 'muted', 'accent']) expect(ratio(token(fg), token(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    expect(ratio('#07121f', token('accent')), 'button text on the accent').toBeGreaterThanOrEqual(4.5);
  });
  it('the new components use no fetch of their own beyond the existing API client, no inline style, and nothing from the design reference code', () => {
    for (const f of ['Shell.tsx', 'Dashboard.tsx']) {
      const src = readFileSync(path.join(here, f), 'utf8');
      expect(src, f).not.toMatch(/\sstyle=\{/);
      expect(src, f).not.toMatch(/base44|@tanstack|lucide|fonts\.googleapis|\bfetch\(/i);
    }
  });
});

describe('layout: one compact header on every route, and the wide pages fill the space after the sidebar', () => {
  it('the page row of the grid takes the spare height, so a short page cannot stretch the top bar (the Requests band)', () => {
    expect(css).toMatch(/\.shell\s*{[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\)/);
    expect(css).toMatch(/grid-template-rows:\s*auto auto minmax\(0, 1fr\)/); // the stacked layout on narrow screens
    expect(css).not.toMatch(/\.shell\s*{[^}]*grid-template-rows:\s*auto auto\s*;/);
  });
  it('only the dashboard and the requests list are wide; the timeline and the other views keep their column', () => {
    const wideOn = (route: string) => /<main[^>]*class="wide"/.test(render([], route));
    expect(wideOn('/dashboard')).toBe(true);
    expect(wideOn('/requests')).toBe(true);
    for (const r of ['/', '/approvals', '/audit', '/limitations', '/outbox', '/requests/0190a5c0-0000-7000-8000-000000000001']) expect(wideOn(r), r).toBe(false);
    expect(css).toMatch(/\.shell main#main\.wide\s*{[^}]*max-width:\s*none/);
  });
  it('the top bar is the same markup on every route', () => {
    const header = (route: string) => /<header[\s\S]*?<\/header>/.exec(render([], route))![0];
    expect(header('/requests')).toBe(header('/dashboard'));
  });
});

describe('the Requests list shows the real payload only', () => {
  const row = (over: Partial<RequestSummary>): RequestSummary => ({ id: '0190a5c0-0000-7000-8000-00000000000a', status: 'EXECUTED', decision: 'ALLOW', primaryReasonCode: null, actionType: 'DATA_ACCESS', resourceName: 'support_tickets_demo', requester: 'Demo Support Requester (synthetic)', createdAt: '2026-11-19T20:33:02.000Z', ...over });
  const html = renderToStaticMarkup(createElement(RequestsTable, { rows: [row({}), row({ id: '0190a5c0-0000-7000-8000-00000000000b', status: 'DENIED', decision: 'DENY', primaryReasonCode: 'DATASET_ACCESS_NOT_APPROVED', resourceName: 'hr_records_demo', requester: null })] }));
  it('is still one table with a header row, and one Timeline link per request', () => {
    expect(html).toContain('<table class="request-rows" aria-label="Action requests">');
    expect(html.match(/<th scope="col">/g)).toHaveLength(6);
    expect(html.match(/<tr>/g)).toHaveLength(3);
    expect(html).toContain('href="#/requests/0190a5c0-0000-7000-8000-00000000000a"');
    expect(html).toContain('href="#/requests/0190a5c0-0000-7000-8000-00000000000b"');
    expect((html.match(/>Timeline<span aria-hidden="true"> →<\/span><\/a>/g) ?? []).length).toBe(2);
  });
  it('uses the recorded outcome labels, the resource, reason code, requester and time as they are, and invents nothing', () => {
    for (const t of ['Allowed and completed', 'Denied', 'support_tickets_demo', 'hr_records_demo', '<code>DATASET_ACCESS_NOT_APPROVED</code>', 'Demo Support Requester (synthetic)', 'unknown', '2026-11-19 20:33:02 UTC']) expect(html, t).toContain(t);
    expect(html).not.toMatch(/Refund request for|Draft a customer response|Read approved fields|AWAITING APPROVAL<|ALL<|Search</);
  });
  it('offers no search and no filter chips: the list contract has no total, search or filter', () => {
    expect(html).not.toMatch(/<input|<select|role="tab"|aria-pressed/);
  });
});

describe('Platform: About us and Contact in the shared navigation', () => {
  const ROLE_SETS: string[][] = [[], ['Administrator'], ['Reviewer'], ['Auditor'], ['Business Owner'], ['Security Owner']];
  it('a Platform group sits directly below Demonstrate, with About us (#/about) then Contact (#/contact), for every role', () => {
    for (const roles of ROLE_SETS) {
      const groups = navGroups(roles);
      expect(groups.map((g) => g.title).slice(-2), roles.join()).toEqual(['Demonstrate', 'Platform']);
      expect(groups[groups.length - 1]!.items.map((i) => [i.label, i.href])).toEqual([['About us', '#/about'], ['Contact', '#/contact']]);
    }
  });
  it('each link is current only on its own route, and nothing else is current there', () => {
    const items = navGroups(['Administrator']).flatMap((g) => g.items);
    const current = (route: string) => items.filter((i) => i.active(route)).map((i) => i.label);
    expect(current('/about')).toEqual(['About us']);
    expect(current('/contact')).toEqual(['Contact']);
    expect(current('/dashboard')).not.toEqual(expect.arrayContaining(['About us']));
  });
  it('the markup marks About us or Contact as the one current page, and the group title is shown', () => {
    for (const [route, name] of [['/about', 'About us'], ['/contact', 'Contact']] as const) {
      const html = render([], route);
      expect(html.match(/aria-current="page"/g), route).toHaveLength(1);
      expect(html).toMatch(new RegExp(`<a href="#/${route.slice(1)}" aria-current="page"><svg class="icon nav-icon"[^>]*aria-hidden="true"[^>]*>.*?</svg><span class="nav-label">${name}</span></a>`));
    }
    expect(render([]).indexOf('>Platform<')).toBeGreaterThan(render([]).indexOf('>Demonstrate<'));
  });
  it('the existing links and their order are unchanged, and the Demo console is at #/demo (signed in, #/ stays its alias)', () => {
    expect(labels([]).slice(0, 7)).toEqual(['Dashboard', 'Approvals', 'Requests', 'Audit search', 'Limitations', 'Demo console', 'Outbox']);
    expect(navGroups([]).flatMap((g) => g.items).find((i) => i.label === 'Demo console')!.href).toBe('#/demo');
  });
});

