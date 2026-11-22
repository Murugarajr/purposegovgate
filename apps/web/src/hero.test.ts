import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Hero } from './Dashboard';
// The signed-out homepage reuses the dashboard's own hero. With no session it must show the same words and layout, and none of the parts that need a session.
const props = { d: null, generation: null, maintenance: false, onRefresh: () => undefined };
const publicHero = renderToStaticMarkup(createElement(Hero, { ...props, publicView: true }));
const signedInHero = renderToStaticMarkup(createElement(Hero, props));
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
describe('the hero on the signed-out homepage', () => {
  it('labels the hero PurposeGovGate (shown in capitals by the hero heading style), not Dashboard', () => {
    expect(publicHero).toContain('<h1 id="dash-h">PurposeGovGate</h1>');
    expect(publicHero).not.toContain('Dashboard');
  });
  it('keeps the hero markup, the title and the copy', () => {
    expect(publicHero).toContain('<div class="hero">');
    expect(publicHero).toContain('class="hero-title"');
    expect(text(publicHero)).toContain('Let agents work. Make humans accountable for what matters.');
    expect(text(publicHero)).toContain('Every request is checked against the registered agent');
    expect(text(publicHero)).toContain('Agent action → governance gate');
  });
  it('shows nothing that comes from a session: no mode label, no Approval queue count, no Refresh and no session tags', () => {
    const t = text(publicHero);
    for (const word of ['Normal', 'Maintenance', 'Approval queue', 'Refresh', 'Generation', 'Showing', 'As of']) expect(t).not.toContain(word);
    expect(publicHero).not.toContain('meta-tags');
  });
  it('offers "Try the demo" as its one action, a demo entry point to #/demo', () => {
    const actions = /<div class="hero-actions">(.*?)<\/div>/.exec(publicHero)?.[1];
    expect(actions).toBe('<a class="btn btn-primary" href="#/demo">Try the demo</a>');
  });
});
describe('the framed illustration', () => {
  it('is a decorative local image: hidden from assistive technology, empty alt, bundled from this origin, with no text and no link', () => {
    const art = /<div class="hero-art" aria-hidden="true">(.*?)<\/div>/.exec(publicHero)?.[1];
    expect(art).toBeDefined();
    const img = /<img [^>]*>/.exec(art!)?.[0];
    expect(img).toBeDefined();
    expect(img).toContain('alt=""');
    expect(img).toMatch(/src="[^"]*hero-seal[^"]*\.svg"/);
    expect(img).not.toMatch(/src="(https?:)?\/\//); // never a third-party or protocol-relative URL
    expect(art).not.toMatch(/<text|<image|href=/);
    expect(signedInHero).toContain('<div class="hero-art" aria-hidden="true">');
  });
});
describe('the hero SVG files', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  it('are static and self-contained: no script, style element, animation, embedded image, foreign content or external reference', () => {
    for (const f of ['hero-seal.svg', 'hero-circuit.svg']) {
      const svg = readFileSync(path.join(here, 'assets', f), 'utf8');
      expect(svg, f).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      expect(svg, f).not.toMatch(/<script|<style|<animate|<set\b|<image|<foreignObject|href=|url\((?!#)|\son[a-z]+=/i);
      expect(svg.replace('xmlns="http://www.w3.org/2000/svg"', ''), f).not.toMatch(/https?:/);
    }
  });
  it('are emitted as files, never inlined as data: URLs that the CSP (default-src self) would block', () => {
    expect(readFileSync(path.join(here, '..', 'vite.config.ts'), 'utf8')).toMatch(/assetsInlineLimit: 0\b/);
  });
});
describe('the AI-generated disclosure', () => {
  const NOTE = 'Hero illustration and circuit background are AI-generated.';
  it('is visible caption text in both heroes, outside the aria-hidden frame, so screen readers read it', () => {
    for (const html of [publicHero, signedInHero]) {
      expect(html).toContain(`<figcaption class="hero-figure-note">${NOTE}</figcaption>`);
      const frame = /<div class="hero-art" aria-hidden="true">(.*?)<\/div>/.exec(html)?.[1];
      expect(frame).toBeDefined();
      expect(frame).not.toContain(NOTE);
      expect(html).not.toMatch(/<figure[^>]*aria-hidden/);
    }
  });
});
describe('the logo mark in the hero eyebrow', () => {
  it('is decorative in both heroes: hidden from assistive technology, with no text, title, image or link of its own', () => {
    for (const html of [publicHero, signedInHero]) {
      const mark = /<svg class="logo-mark hero-mark"[^>]*>(.*?)<\/svg>/.exec(html);
      expect(mark).not.toBeNull();
      expect(mark![0]).toContain('aria-hidden="true"');
      expect(mark![1]).not.toMatch(/<text|<title|<image|href=/);
    }
    expect(text(publicHero)).toContain('Agent action → governance gate');
  });
});
describe('the hero on the signed-in dashboard is unchanged', () => {
  it('still shows the mode label, the three actions and the same copy', () => {
    const t = text(signedInHero);
    expect(t).toContain('Normal');
    expect(t).toContain('Try the demo');
    expect(signedInHero).toContain('<a class="btn btn-primary" href="#/demo">Try the demo</a>');
    expect(t).toContain('Approval queue');
    expect(t).toContain('Refresh');
    expect(t).toContain('Let agents work. Make humans accountable for what matters.');
    expect(signedInHero).toContain('hero-actions');
  });
  it('keeps the Dashboard label on the authenticated dashboard', () => {
    expect(signedInHero).toContain('<h1 id="dash-h">Dashboard</h1>');
    expect(signedInHero).not.toContain('PurposeGovGate');
  });
});
