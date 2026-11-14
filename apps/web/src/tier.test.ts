import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TierBadge, TierGuidance, TierLegend } from './Tier';
import { TIERS, TIER_GUIDELINES, TIER_LABEL, TIER_LEGEND, tierConsequences } from './tier-text';

// R7.2, R7.3, R7.8 and R7.9: the tier display wording is the requirements wording, and it never claims enforcement the engine does not have.
const REQ = readFileSync(fileURLToPath(new URL('../../../.kiro/specs/purposegovgate-mvp/requirements.md', import.meta.url)), 'utf8');
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el).replace(/&#x27;/g, "'").replace(/&quot;/g, '"');

describe('wording comes from the requirements', () => {
  it('R7.2: the four classification guidelines are the requirement\'s own words, in order', () => {
    const line = `LOW for ${TIER_GUIDELINES.LOW}; MEDIUM for ${TIER_GUIDELINES.MEDIUM}; HIGH for ${TIER_GUIDELINES.HIGH}; CRITICAL for ${TIER_GUIDELINES.CRITICAL}.`;
    expect(REQ).toContain(line);
  });
  it('R7.8: the label is "internal governance classification(s) under configured Policy", as the requirement words it', () => {
    expect(REQ).toContain('as internal governance classifications under configured Policy');
    expect(TIER_LEGEND).toContain('internal governance classifications under configured Policy');
    expect(TIER_LABEL).toBe('internal governance classification under configured Policy');
  });
  it('R7.9: the legend says a tier is not a legal, regulatory or compliance determination, and the display makes no certification claim', () => {
    expect(REQ).toContain('SHALL NOT present a Risk Tier as a legal, regulatory, or compliance determination');
    expect(TIER_LEGEND).toMatch(/not legal, regulatory or compliance determinations/);
    const all = TIERS.flatMap((t) => [...tierConsequences(t).enforced, ...tierConsequences(t).notEnforced]).join(' ') + TIER_LEGEND;
    expect(all).not.toMatch(/certif|compliant with|approved by regulator|guarantee/i);
  });
});

describe('R7.3 consequences distinguish what happens from what the engine does not do', () => {
  it.each(TIERS)('%s: lists real consequences, and states that the tier does not drive enforcement', (t) => {
    const c = tierConsequences(t);
    expect(c.enforced.join(' ')).toMatch(/increments the use case's version/);
    expect(c.enforced.join(' ')).toContain(`"${t} risk" in the approval queue`);
    expect(c.notEnforced.join(' ')).toMatch(/does not read the tier/);
    expect(c.notEnforced.join(' ')).toMatch(/does not decide which actions need approval/);
    // Nothing under "enforced" claims the tier changes approvals, limits or checks.
    expect(c.enforced.join(' ')).not.toMatch(/additional approval|stricter|extra check|blocks|limit/i);
  });
  it('only CRITICAL carries the Reviewer-approval consequence of lowering (R7.6, R7.7)', () => {
    expect(tierConsequences('CRITICAL').enforced.join(' ')).toMatch(/Reviewer other than the person who proposed it/);
    for (const t of ['LOW', 'MEDIUM', 'HIGH'] as const) expect(tierConsequences(t).enforced.join(' ')).toMatch(/can be changed directly/);
  });
});

describe('what the tier-selection panel renders', () => {
  const actions = [{ tool: 'refund_request_tool', operation: 'FINANCIAL', riskLevel: 'HIGH', reasons: ['its operation type is FINANCIAL'] }];
  it('shows the legend, all four guidelines, the chosen tier\'s consequences, the actions needing approval, and the not-enforced section', () => {
    const out = html(createElement(TierGuidance, { tier: 'CRITICAL', actions }));
    expect(out).toContain(TIER_LEGEND);
    for (const t of TIERS) expect(out).toContain(`<strong>${t}</strong> for ${TIER_GUIDELINES[t]}`);
    expect(out).toContain('(the tier you chose)');
    expect(out).toContain('Consequences of choosing CRITICAL');
    expect(out).toContain('Actions that will require human approval');
    expect(out).toContain('refund_request_tool');
    expect(out).toContain('its operation type is FINANCIAL');
    expect(out).toContain('What the tier does not do');
    expect(out).toContain('does not read the tier');
    expect(out).toContain('Reviewer other than the person who proposed it');
  });
  it('says so when no linked Tool is High-Impact, instead of inventing an action', () => {
    expect(html(createElement(TierGuidance, { tier: 'LOW', actions: [] }))).toContain('None of this use case\'s linked Tools is High-Impact today.');
  });
  it('a tier is never shown bare: the badge carries the label, and the legend is one component', () => {
    const b = html(createElement(TierBadge, { tier: 'HIGH' }));
    expect(b).toContain('HIGH');
    expect(b).toContain('internal governance classification');
    expect(b).toContain(`title="HIGH: ${TIER_LABEL}"`);
    expect(html(createElement(TierLegend))).toContain(TIER_LEGEND);
  });
});
