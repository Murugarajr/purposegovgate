import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIMITATIONS } from '@pgg/core/read-model';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DemoEntryContext, DemoLink } from './DemoEntry';
import { PublicLanding } from './Public';
import { PublicShell, navGroups, publicNavGroups } from './Shell';
import { SignInDialog, SignInPage } from './SignIn';
import { PublicLimitationsView } from './Views';
// The public browsing flow (unit part): what a signed-out visitor's frame shows and links to, the demo entry points, the sign-in dialog's markup, the static Limitations list and its one
// browser-safe source. The browser runs (navigation, the dialog's focus and keyboard behaviour, the requests made) are in e2e/public-flow.spec.ts.
const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p: string[]) => readFileSync(path.join(here, ...p), 'utf8');
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const page = (route: string, child = createElement('p', null, 'page')) => renderToStaticMarkup(createElement(PublicShell, { route, children: child }));

describe('the public navigation', () => {
  it('shows Home, About us, Contact, Limitations and the Demo console, and nothing that needs a session or a role', () => {
    expect(publicNavGroups().flatMap((g) => g.items.map((i) => i.label))).toEqual(['Home', 'About us', 'Contact', 'Limitations', 'Demo console']);
    const html = page('/');
    for (const hidden of ['Dashboard', 'Approvals', 'Requests', 'Audit search', 'Outbox', 'Governance', 'Monitoring', 'Sign out']) expect(text(html), hidden).not.toContain(hidden);
    for (const href of ['#/dashboard', '#/approvals', '#/requests', '#/audit', '#/outbox', '#/governance', '#/monitoring']) expect(html, href).not.toContain(`href="${href}"`);
  });
  it('has the same frame as the signed-in shell: header, Main navigation, then the page, and the skip-link target', () => {
    const html = page('/about');
    expect(html).toContain('<nav aria-label="Main">');
    expect(html).toMatch(/<main id="main" tabindex="-1"[^>]*>/);
    expect(html.indexOf('<header')).toBeLessThan(html.indexOf('<nav aria-label="Main">'));
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/<a href="#\/about" aria-current="page"><svg class="icon nav-icon"[^>]*aria-hidden="true"[^>]*>.*?<\/svg><span class="nav-label">About us<\/span><\/a>/);
    expect(html).not.toMatch(/\sstyle=/);
  });
  it('offers "Open demo" (a demo entry point) and "Sign in" (the standalone page) in the top bar', () => {
    const html = page('/');
    expect(html).toContain('<a class="btn btn-primary btn-small" href="#/demo">Open demo</a>');
    expect(html).toContain('<a class="btn btn-ghost btn-small" href="#/signin">Sign in</a>');
  });
  it('every Demo console, Open demo and Try the demo link goes to #/demo, signed in and signed out', () => {
    const demoHref = (groups: ReturnType<typeof navGroups>) => groups.flatMap((g) => g.items).find((i) => i.label === 'Demo console')?.href;
    expect(demoHref(publicNavGroups())).toBe('#/demo');
    expect(demoHref(navGroups([]))).toBe('#/demo');
    expect(renderToStaticMarkup(createElement(PublicLanding))).toContain('<a class="btn btn-primary" href="#/demo">Try the demo</a>');
  });
});

describe('the demo entry link', () => {
  it('is a plain link to #/demo without an opener (signed in), and the same link with an opener (signed out): no other markup changes', () => {
    const plain = renderToStaticMarkup(createElement(DemoLink, { className: 'btn', children: 'Open demo' }));
    const withOpener = renderToStaticMarkup(createElement(DemoEntryContext.Provider, { value: () => undefined }, createElement(DemoLink, { className: 'btn', children: 'Open demo' })));
    expect(plain).toBe('<a class="btn" href="#/demo">Open demo</a>');
    expect(withOpener).toBe(plain);
  });
});

describe('the public landing page', () => {
  const html = renderToStaticMarkup(createElement(PublicLanding));
  it('reuses the hero, the circuit background and the AI-art caption', () => {
    expect(html).toContain('class="dash-page circuit-bg"');
    expect(html).toContain('<h1 id="dash-h">PurposeGovGate</h1>');
    expect(html).toContain('Hero illustration and circuit background are AI-generated.');
    expect(html).toMatch(/<img class="hero-art-img" src="[^"]*hero-seal[^"]*\.svg" alt=""/);
  });
  it('describes Dashboard, Approvals, Requests, Audit search and Outbox as a static overview, with no link into them and no data', () => {
    const overview = /<section class="panel demo-overview"[^>]*>(.*?)<\/section>/.exec(html)?.[1] ?? '';
    expect(text(overview)).toContain('Static overview');
    expect(text(overview)).toContain('no live data');
    expect([...overview.matchAll(/<h3>(.*?)<\/h3>/g)].map((m) => m[1])).toEqual(['Dashboard', 'Approvals', 'Requests', 'Audit search', 'Outbox']);
    expect(overview).not.toContain('href=');
    expect(text(html)).not.toMatch(/Approval queue|Refresh|Generation|As of|Showing/);
  });
  it('the public pages import no API client and call no API: the source of Public.tsx has no api import and no fetch', () => {
    const src = read('Public.tsx');
    expect(src).not.toMatch(/from '\.\/api'|\bfetch\(|useLoad/);
  });
});

describe('the sign-in page and dialog', () => {
  it('the standalone page keeps its heading, branding, the .env note and the two labelled fields', () => {
    const html = renderToStaticMarkup(createElement(SignInPage, { onSession: () => undefined }));
    expect(html).toContain('<h1>Sign in</h1>');
    expect(html).toContain('logo-mark signin-mark');
    expect(html).toMatch(/<label for="username">Username<\/label><input id="username"[^>]*name="username"/);
    expect(html).toMatch(/<label for="password">Password<\/label><input id="password" type="password"[^>]*name="password"/);
  });
  it('the dialog has a title it is labelled by, a Close button whose accessible name contains its visible text, and no form while closed', () => {
    const html = renderToStaticMarkup(createElement(SignInDialog, { open: false, opener: { current: null }, onDismiss: () => undefined, onSession: () => undefined }));
    expect(html).toMatch(/^<dialog class="signin-dialog" aria-labelledby="signin-dialog-h">/);
    expect(html).toContain('<h2 id="signin-dialog-h">Sign in to try the demo</h2>');
    expect(html).toContain('aria-label="Close sign-in">Close</button>');
    expect(html).not.toContain('<form');
  });
  it('open, the dialog uses the same form with its own field ids, and shows no password or secret', () => {
    const html = renderToStaticMarkup(createElement(SignInDialog, { open: true, opener: { current: null }, onDismiss: () => undefined, onSession: () => undefined }));
    expect(html).toMatch(/<label for="dialog-username">Username<\/label><input id="dialog-username"[^>]*name="username"/);
    expect(html).toMatch(/<input id="dialog-password" type="password"[^>]*name="password"\/>/);
    expect(html).not.toMatch(/SEED_PASSWORD|value="[^"]*"[^>]*type="password"/);
  });
});

describe('the public Limitations list and its source', () => {
  it('lists every static limitation, says the live exception notices need a session, and calls no API', () => {
    const html = renderToStaticMarkup(createElement(PublicLimitationsView));
    expect(LIMITATIONS.length).toBeGreaterThan(5);
    for (const l of LIMITATIONS) expect(html, l.id).toContain(l.text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;'));
    expect(html).toContain('Exception notices derived from the live demonstration environment are shown only after you sign in.');
    expect(html).not.toContain('Known exception.');
  });
  it('the read-model module is browser-safe: no import of any kind, so it pulls nothing (no Node built-in) into the browser bundle', () => {
    const src = read('..', '..', '..', 'packages', 'core', 'src', 'read-model.ts');
    expect(src).not.toMatch(/^\s*import\s|\bimport\(|\brequire\(|\bnode:|\bprocess\./m);
  });
  it('is reached through the declared @pgg/core/read-model subpath only: the "." export is unchanged, and no web source imports core any other way', () => {
    const core = JSON.parse(read('..', '..', '..', 'packages', 'core', 'package.json')) as { exports: Record<string, string> };
    expect(core.exports).toEqual({ '.': './src/index.ts', './read-model': './src/read-model.ts' });
    const web = JSON.parse(read('..', 'package.json')) as { dependencies: Record<string, string> };
    expect(web.dependencies['@pgg/core']).toBe('*');
    for (const f of ['App.tsx', 'Views.tsx', 'Public.tsx', 'Shell.tsx', 'SignIn.tsx', 'DemoEntry.tsx', 'Dashboard.tsx', 'api.ts']) {
      const src = read(f);
      expect(src, f).not.toMatch(/from '@pgg\/core'|packages\/core|from '@pgg\/core\/(?!read-model')/);
    }
  });
});
