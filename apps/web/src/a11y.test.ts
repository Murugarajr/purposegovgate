import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Themed } from './Views';
// U-01 (unit part, R21.1, R21.3 to R21.7, design 9.4): the design tokens meet WCAG 2.2 AA contrast for text AND for the boundary of a control, focus is visible on every kind of control, motion is
// reduced on request, and a themed label always carries the plain term. The axe scan and the keyboard-only runs are in e2e/U-01.a11y.spec.ts. This file does not replace them.
const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8');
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
describe('contrast of the design tokens (dark by default)', () => {
  it('dark is the default colour scheme', () => {
    expect(css).toMatch(/:root\s*{[^}]*color-scheme:\s*dark/);
    expect(css).not.toMatch(/prefers-color-scheme:\s*light/);
  });
  it('text and links meet 4.5:1 on both the page and the panel background', () => {
    for (const bg of ['bg', 'panel']) {
      for (const fg of ['text', 'muted', 'accent', 'good', 'bad', 'warn']) expect(ratio(token(fg), token(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(ratio('#07121f', token('accent')), 'button text on the accent').toBeGreaterThanOrEqual(4.5);
  });
  it('the boundary of a control and the focus ring meet 3:1 (WCAG 1.4.11), which a text-only scan does not check', () => {
    for (const bg of ['bg', 'panel']) {
      expect(ratio(token('control-border'), token(bg)), `control border on ${bg}`).toBeGreaterThanOrEqual(3);
      expect(ratio(token('accent'), token(bg)), `focus ring on ${bg}`).toBeGreaterThanOrEqual(3);
    }
    // Inputs, selects, textareas and secondary buttons all use the control border, not the decorative one.
    expect(css).toMatch(/input, select, textarea\s*{[^}]*border:\s*1px solid var\(--control-border\)/);
    expect(css).toMatch(/button\.secondary\s*{[^}]*border:\s*1px solid var\(--control-border\)/);
  });
});
describe('focus, motion and structure', () => {
  it('focus is visible on links, buttons, inputs, selects, textareas, summaries and anything focusable by tabindex', () => {
    const rule = /([^{}]*:focus-visible[^{]*){[^}]*outline:\s*3px solid var\(--accent\)/.exec(css);
    expect(rule).toBeTruthy();
    for (const el of ['a', 'button', 'input', 'select', 'textarea', 'summary', '[tabindex]']) expect(rule![1], el).toMatch(new RegExp(`(^|[\\s,])${el.replace(/[[\]]/g, '\\$&')}:focus-visible`));
  });
  it('motion is switched off for people who ask for reduced motion, and the stylesheet animates nothing else', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*{[^}]*animation:\s*none !important[^}]*transition:\s*none !important/);
    const outside = css.replace(/@media \(prefers-reduced-motion: reduce\)[^\n]*/g, '');
    expect(outside).not.toMatch(/@keyframes|animation:|transition:/);
    expect(css).not.toMatch(/autoplay|<audio|<video/i);
  });
  it('body text and controls use the system font: no decorative font anywhere (R21.4)', () => {
    expect(css).toMatch(/font-family:\s*system-ui/);
    expect(css).not.toMatch(/@font-face|fonts\.googleapis|font-family:\s*['"]?(Creepster|Nosifer|Eater|Butcherman)/i);
  });
  it('a themed label always carries its plain governance term (R21.6)', () => {
    for (const [theme, plain] of [['Watchtower', 'Monitoring'], ['Coven registry', 'Agent detail'], ['Circle of reach', 'Scope'], ['Threshold', 'Approval queue'], ['Black ledger', 'Audit timeline']] as const) {
      const html = renderToStaticMarkup(createElement(Themed, { theme, plain }));
      expect(html).toContain(theme);
      expect(html).toContain(`(${plain})`);
    }
  });
  it('there are no game mechanics in the views (R21.7)', () => {
    const src = ['Views.tsx', 'Monitoring.tsx', 'App.tsx', 'Governance.tsx'].map((f) => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), f), 'utf8')).join('\n');
    expect(src).not.toMatch(/\b(leaderboard|achievement|badge points|level up|\bXP\b|reward)\b/i);
  });
});
