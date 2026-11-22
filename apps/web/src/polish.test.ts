import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SessionBody } from './api';
import { Contact } from './Platform';
import { AppShell, PublicShell, navGroups, publicNavGroups } from './Shell';
import { ThemeToggle } from './Theme';
// The UI polish pass: navigation icons (decorative, one style, only on links the person already sees), the Contact addresses, the theme toggle, and the CSS of the optional
// spooky theme (a ghost cursor for desktop mouse users only, with native functional cursors, and decorations that switch off with the theme). Browser checks are separate.
const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, 'styles.css'), 'utf8');
const session = (roles: string[]): SessionBody => ({ account: { id: 'a', username: 'u', displayName: 'Demo Person (synthetic)', roles }, csrfToken: 't', environmentGeneration: null, maintenance: false });
const signedIn = (roles: string[]) => renderToStaticMarkup(createElement(AppShell, { route: '/dashboard', session: session(roles), onSignOut: () => undefined, children: createElement('p', null, 'page') }));
const signedOut = () => renderToStaticMarkup(createElement(PublicShell, { route: '/', children: createElement('p', null, 'page') }));
const navLinks = (html: string) => [...(/<nav aria-label="Main">(.*?)<\/nav>/.exec(html)?.[1] ?? '').matchAll(/<a [^>]*>(.*?)<\/a>/g)].map((m) => m[1]!);

describe('navigation icons', () => {
  it('every link the person sees has exactly one decorative icon before its label, in every role and signed out', () => {
    for (const html of [signedOut(), signedIn([]), signedIn(['Auditor']), signedIn(['Administrator'])]) {
      const links = navLinks(html);
      expect(links.length).toBeGreaterThan(4);
      for (const l of links) {
        expect(l.match(/<svg /g), l).toHaveLength(1);
        expect(l).toMatch(/^<svg class="icon nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">/);
        expect(l).not.toMatch(/<title|<text/);
        expect(l).toMatch(/<span class="nav-label">[^<]+<\/span>/);
      }
    }
  });
  it('adds no link and reveals no role-gated item: the labels are exactly the existing ones for each role', () => {
    const labels = (html: string) => navLinks(html).map((l) => /<span class="nav-label">([^<]+)<\/span>/.exec(l)![1]);
    expect(labels(signedOut())).toEqual(publicNavGroups().flatMap((g) => g.items.map((i) => i.label)));
    for (const roles of [[], ['Auditor'], ['Administrator']]) expect(labels(signedIn(roles)), roles.join()).toEqual(navGroups(roles).flatMap((g) => g.items.map((i) => i.label)));
    expect(labels(signedIn([]))).not.toContain('Governance');
    expect(labels(signedIn([]))).not.toContain('Monitoring');
    expect(labels(signedOut())).not.toContain('Dashboard');
  });
});

describe('the Contact cards', () => {
  it('each card has its icon (envelope for Support, shield for Security), its title and its address as a mailto link', () => {
    const html = renderToStaticMarkup(createElement(Contact, { roles: [] }));
    const cards = [...html.matchAll(/<section class="panel contact-card"[^>]*>(.*?)<\/section>/g)].map((m) => m[1]!);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatch(/<svg class="icon card-icon"[^>]*aria-hidden="true"[^>]*><rect x="3.5" y="5.5"/); // envelope
    expect(cards[0]).toContain('<a href="mailto:support@purposegovgate.com">support@purposegovgate.com</a>');
    expect(cards[1]).toMatch(/<svg class="icon card-icon"[^>]*aria-hidden="true"[^>]*><path d="M12 3.5 5 6v5.5/); // shield
    expect(cards[1]).toContain('<a href="mailto:security@purposegovgate.com">security@purposegovgate.com</a>');
  });
});

describe('the spooky theme', () => {
  it('the toggle is a real button named "Spooky theme", on by default, with its state in aria-pressed', () => {
    const html = renderToStaticMarkup(createElement(ThemeToggle));
    expect(html).toMatch(/^<button type="button" class="secondary theme-toggle" aria-pressed="true">/);
    expect(html.replace(/<span class="theme-state" aria-hidden="true">[^<]*<\/span>/, '').replace(/<[^>]+>/g, '')).toBe('Spooky theme');
    expect(signedOut()).toContain('class="secondary theme-toggle"');
    expect(signedIn([])).toContain('class="secondary theme-toggle"');
  });
  it('the ghost cursor applies only to a fine, hovering pointer with the theme on, falls back to the native cursor, and keeps the functional cursors', () => {
    const media = /@media \(hover: hover\) and \(pointer: fine\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    expect(media).toContain(":root[data-spooky='on'] body { cursor: url('./assets/ghost-cursor.svg') 7 5, auto; }");
    expect(css.replace(media, '')).not.toContain('ghost-cursor.svg'); // nowhere else: touch devices and the theme off keep the native cursor
    expect(media).toMatch(/a\[href\], button, summary, select[^}]*\{ cursor: pointer; \}/);
    expect(media).toMatch(/textarea, \[contenteditable='true'\]\) \{ cursor: text; \}/);
    expect(media).toMatch(/button:disabled, input:disabled, select:disabled, textarea:disabled\) \{ cursor: not-allowed; \}/);
    expect(css).not.toMatch(/cursor:\s*none/);
  });
  it('the decorations exist only with the theme on, sit in a background (never over content or clickable), and nothing animates', () => {
    for (const rule of css.match(/^[^\n]*cobweb\.svg[^\n]*$/gm) ?? []) expect(rule).toMatch(/^:root\[data-spooky='on'\] \.sidebar \{ background-image:/);
    expect(css).toMatch(/@media \(max-width: 56rem\) \{ :root\[data-spooky='on'\] \.sidebar \{ background-image: none; \} \}/);
    const outside = css.replace(/@media \(prefers-reduced-motion: reduce\)[^\n]*/g, '');
    expect(outside).not.toMatch(/@keyframes|animation:|transition:/);
  });
  it('the cursor and cobweb assets are static, self-contained SVG files (no script, style, animation, embedded image or external reference)', () => {
    for (const f of ['ghost-cursor.svg', 'cobweb.svg']) {
      const svg = readFileSync(path.join(here, 'assets', f), 'utf8');
      expect(svg, f).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      expect(svg, f).not.toMatch(/<script|<style|<animate|<set\b|<image|<foreignObject|href=|url\((?!#)|\son[a-z]+=/i);
      expect(svg.replace('xmlns="http://www.w3.org/2000/svg"', ''), f).not.toMatch(/https?:/);
    }
  });
});

describe('the Monitoring configuration form layout', () => {
  it('uses the reusable form grid: ordinary fields in equal columns, the phrases textarea and the Reason on their own rows, the button on its own row; labels and fields unchanged', () => {
    const src = readFileSync(path.join(here, 'Monitoring.tsx'), 'utf8');
    expect(src).toContain('<form className="gov-form form-grid" onSubmit={(e) => void submit(e)} aria-label="Monitoring configuration">');
    expect(src).toContain('<label className="field-wide">Prohibited phrases, one per line (case-insensitive literal match)<textarea name="phrases" rows={5}');
    expect(src).toContain('<label className="field-wide">Reason<input name="reason" required maxLength={500} /></label>');
    expect(src).toContain('<label>Price of one tool invocation (simulation units, not money)<input type="number" name="costs.tool_invocation"');
    expect(css).toMatch(/\.gov-form\.form-grid \{ display: grid; grid-template-columns: repeat\(auto-fill, minmax\(min\(100%, 14rem\), 1fr\)\);[^}]*align-items: end; \}/);
    expect(css).toContain('.gov-form.form-grid > .field-wide { grid-column: 1 / -1; }');
    expect(css).toContain('.gov-form.form-grid > button { grid-column: 1 / -1; justify-self: start; }');
  });
});

describe('focus scrolling keeps the focus ring on screen', () => {
  const desktop = /@media \(min-width: 56\.0625rem\) and \(min-height: 32rem\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  it('base protection: the scrolling element (html) keeps one block scroll-padding of at least the ring extent (3px outline + 2px offset) at every width', () => {
    const topLevelHtml = [...css.matchAll(/^html \{([^}]*)\}/gm)].map((m) => m[1]!.trim());
    expect(topLevelHtml).toEqual(['scroll-padding-block: 0.5rem;']);
    expect(css).toMatch(/a:focus-visible, button:focus-visible[^{]*\{ outline: 3px solid var\(--accent\); outline-offset: 2px; \}/); // 0.5rem (8px) >= 3px + 2px
  });
  it('desktop protection: the pinned top bar, the sidebar offset and the document focus clearance share one height contract, and the sidebar has its own clearance', () => {
    expect(desktop).toContain(':root { --topbar-h: 4.25rem; }');
    expect(desktop).toContain('html { scroll-padding-top: calc(var(--topbar-h) + 0.5rem); }'); // only the top grows; the base bottom clearance stays
    expect(desktop).toMatch(/\.topbar \{ position: sticky; top: 0; z-index: 5; min-height: var\(--topbar-h\); \}/); // a minimum, never a clipping height
    expect(desktop).toMatch(/\.sidebar \{ position: sticky; top: var\(--topbar-h\);[^}]*overflow-y: auto;[^}]*scroll-padding-block: 0\.5rem; \}/);
    expect(css).toMatch(/\.skip-link \{[^}]*z-index: 10;/); // the skip link stays above the pinned bar (z-index 5)
  });
  it('no scroll-padding anywhere is smaller than the ring clearance, and none reduces the bottom edge', () => {
    const decls = [...css.matchAll(/scroll-padding[a-z-]*:\s*([^;]+);/g)].map((m) => m[0]);
    expect(decls).toEqual(['scroll-padding-block: 0.5rem;', 'scroll-padding-top: calc(var(--topbar-h) + 0.5rem);', 'scroll-padding-block: 0.5rem;']);
  });
});

describe('facts lists with long values', () => {
  it('a long unbroken value (an Alert threshold JSON) wraps inside its dd: min-width 0 and overflow-wrap anywhere, with no truncation, hiding or font change', () => {
    const rule = /dl\.facts dd \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('min-width: 0;');
    expect(rule).toContain('overflow-wrap: anywhere;');
    expect(rule).not.toMatch(/overflow:\s*hidden|text-overflow|white-space:\s*nowrap|font-size/);
    expect(css).toMatch(/dl\.facts \{ display: grid; grid-template-columns: max-content 1fr;/);
  });
});
