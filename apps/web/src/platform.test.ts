import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { About, Contact } from './Platform';
// UI integration: the Platform pages are static. They link to each other, state only what the project documents, and publish no address, form, hours or service level.
const about = renderToStaticMarkup(createElement(About));
const contact = (roles: string[]) => renderToStaticMarkup(createElement(Contact, { roles }));
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('About us', () => {
  it('has the heading, an intro, a Contact the team link to #/contact, and the Limitations link', () => {
    expect(about).toContain('<h1 id="about-h">About PurposeGovGate</h1>');
    expect(about).toMatch(/<a class="btn btn-ghost btn-small" href="#\/contact">Contact the team/);
    expect(about).toContain('href="#/limitations"');
    expect(about).toContain('page-desc');
  });
  it('has the mission card with The problem, The gate and The limits under it', () => {
    expect(about).toContain('id="mission-h"');
    const heads = [...about.matchAll(/<h3>([^<]+)<\/h3>/g)].map((m) => m[1]);
    expect(heads.slice(0, 3)).toEqual(['The problem', 'The gate', 'The limits']);
  });
  it('has the six steps in order, and says approval applies where policy requires it, not to every request', () => {
    const steps = [...about.matchAll(/<li><span class="step-n"[^>]*>(\d\d)<\/span><div><h3>([^<]+)<\/h3>/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(steps).toEqual(['01 Registered only', '02 Purpose declared', '03 Policy evaluated', '04 Human decides', '05 Bounded execution', '06 Evidence kept']);
    expect(text(about)).toContain('Only where policy requires it');
    expect(text(about)).toContain('A request that policy allows needs no approval');
  });
  it('stays inside the documented claims: no compliance, certification, exactly-once or tamper-proof claim', () => {
    const t = text(about);
    expect(t).not.toMatch(/\b(compliant|certified|certification|guarantee[sd]?|exactly-once|production-ready)\b/i);
    expect((t.match(/tamper-proof/gi) ?? []).length).toBe((t.match(/not tamper-proof/gi) ?? []).length);
    expect(t).toContain('allowed under configured policy');
    expect(t).toContain('Supported Integration');
  });
});

describe('Contact', () => {
  const html = contact([]);
  it('has the heading and an About the gate link back to #/about', () => {
    expect(html).toContain('<h1 id="contact-h">Contact and support</h1>');
    expect(html).toMatch(/<a class="btn btn-ghost btn-small" href="#\/about"><span aria-hidden="true">← <\/span>About the gate<\/a>/);
  });
  it('has the Support and the Security and incidents cards side by side, and the six checklist items', () => {
    expect(html).toContain('<div class="cards-2 contact-cards">');
    expect([...html.matchAll(/<h2 id="(?:support|security)-h">([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual(['Support', 'Security and incidents']);
    const items = [...html.matchAll(/<li><h3>([^<]+)<\/h3>/g)].map((m) => m[1]);
    expect(items).toEqual(['Request or correlation ID', 'Agent key and version', 'Timestamp and timezone', 'Resource and operation', 'Expected vs observed behavior', 'Approval reference, if applicable']);
  });
  it('lists exactly the two approved addresses as mailto links, with no form, and promises no response time, hours, service level or operation', () => {
    const links = [...html.matchAll(/<a href="(mailto:[^"]+)">([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]);
    expect(links).toEqual([['mailto:support@purposegovgate.com', 'support@purposegovgate.com'], ['mailto:security@purposegovgate.com', 'security@purposegovgate.com']]);
    expect(html).not.toMatch(/<form|<input|<textarea|<button/i);
    const NOTE = 'No response time, support hours or service level is stated for these addresses.';
    expect(text(html).split(NOTE)).toHaveLength(2); // the note, once
    expect(text(html).replace(NOTE, '')).not.toMatch(/support hours|business day|within \d+|SLA|response time|24\/7|monitored|staffed|we (will )?respond|operational/i);
  });
  it('warns against sharing passwords, tokens or customer data, and never asks for them', () => {
    expect(text(html)).toContain('Do not include passwords, access tokens or real customer data');
  });
  it('shows a Governance actions link only to roles that already have the Governance navigation item', () => {
    for (const r of ['Administrator', 'Reviewer', 'Security Owner', 'Business Owner', 'Data Owner', 'Legal Owner']) expect(contact([r]), r).toContain('href="#/governance"');
    for (const roles of [[], ['Auditor']]) expect(contact(roles), roles.join()).not.toContain('href="#/governance"');
  });
});
