import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { navLink, signIn } from './support';
// UI integration, slice 1: the new sidebar, top bar and dashboard lead into the REAL Demo console and the REAL audit timeline, and show only what the existing APIs return.
// What this spec writes (all in the disposable e2e database, through the application): one sign-in per person, and ONE governed read ("Answer ticket TCK-1042", an allowed request with its five audit
// events). It writes no refund, no draft and no outbox row, and it uses no direct database helper. It runs last in file order, so its request is the newest one the requester can see.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const GROUPS = ['Registry', 'Govern', 'Evidence', 'Demonstrate', 'Platform'];

test('sign-in from the hero, then the real Demo console; the sidebar, the dashboard and the timeline are all the real views', async ({ page }) => {
  await signIn(page, 'demo-requester'); // signs in from the public landing page through the sign-in dialog; the Demo console opens
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Demo console' })).toHaveAttribute('aria-current', 'page');
  // A plain requester has the same links as before: no Governance, no Monitoring.
  await expect(nav.getByRole('link')).toHaveText(['Dashboard', 'ApprovalsThreshold', 'Requests', 'Audit searchBlack ledger', 'Limitations', 'Demo console', 'Outbox', 'About us', 'Contact']);
  await expect(nav.getByRole('link', { name: 'Governance' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Monitoring' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open demo' })).toHaveAttribute('href', '#/demo');

  // One real governed read, so the dashboard and the timeline have real data to show.
  await page.getByRole('button', { name: 'Answer ticket TCK-1042' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Allowed and completed' })).toBeVisible();

  await navLink(page, 'Dashboard').click();
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  await expect(page.getByText('Loading…')).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
  // The hero: its primary action opens the real console, and its numbers come from the same response as the tiles below it.
  await expect(page.getByText('Let agents work.')).toBeVisible();
  const queueLink = page.getByRole('link', { name: /^Approval queue: \d+ waiting$/ });
  await expect(queueLink).toHaveAttribute('href', '#/approvals');
  const waiting = Number(/(\d+) waiting/.exec((await queueLink.innerText()))![1]);
  const tile = page.locator('.tile').filter({ has: page.getByRole('heading', { name: 'Pending approvals' }) });
  await expect(tile.locator('.stat')).toHaveText(String(waiting));
  await expect(page.getByLabel('About this view')).toContainText('your own requests'); // the role scope is stated
  expect((await page.getByLabel('About this view').innerText()).match(/GENERATION\s*[0-9a-f]{8}/i)).not.toBeNull();
  // Widgets without an honest source are not drawn: no decision mix, no invented counts, no preview marker.
  for (const text of ['Decision mix', 'preview data', 'Activity stream']) await expect(page.getByText(text)).toHaveCount(0);

  // The audit events panel is exactly what GET /api/v1/audit returns for this person: the same events, in the same (newest first) order.
  const api = await page.request.get('/api/v1/audit?limit=8');
  expect(api.ok()).toBe(true);
  const body = (await api.json()) as { total: number; events: { seq: string; requestId: string | null }[] };
  const items = page.getByRole('region', { name: 'Recent audit events' }).getByRole('listitem');
  await expect(items).toHaveCount(body.events.length);
  expect(body.events.length).toBeGreaterThan(0);
  expect(await items.locator('.activity-seq').allInnerTexts()).toEqual(body.events.map((e) => `#${e.seq}`));
  await expect(page.getByRole('region', { name: 'Recent audit events' })).toContainText(`${body.total} events in all`);

  // "Try the demo" opens the real Demo console.
  await page.getByRole('link', { name: 'Try the demo' }).click();
  await expect(page.getByRole('heading', { name: 'Demo console' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Answer ticket TCK-1042' })).toBeVisible();

  // The newest event with a request opens that request's real audit timeline (the view is unchanged): the five evidence events of the allowed read, in order.
  await navLink(page, 'Dashboard').click();
  const newest = page.getByRole('region', { name: 'Recent audit events' }).getByRole('listitem').first();
  await newest.getByRole('link', { name: 'Timeline' }).click();
  await expect(page.getByRole('heading', { name: 'Audit timeline' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Audit events' }).getByRole('listitem')).toHaveText([
    /asked to perform an action/, /policy engine evaluated/, /intent to run the allowed read/, /approved data read ran/, /committed together/,
  ]);
  await expect(nav.getByRole('link', { name: 'Requests' })).toHaveAttribute('aria-current', 'page');
});

test('an Administrator sees every group and link, the hero states the scope, and the dashboard has no detectable axe violation', async ({ page }) => {
  await signIn(page, 'demo-admin');
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const g of GROUPS) await expect(nav.getByText(g, { exact: true })).toBeVisible();
  await expect(nav.getByRole('link')).toHaveText(['Dashboard', 'ApprovalsThreshold', 'Governance', 'Requests', 'Audit searchBlack ledger', 'MonitoringWatchtower', 'Limitations', 'Demo console', 'Outbox', 'About us', 'Contact']);
  await navLink(page, 'Dashboard').click();
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  await expect(page.getByText('Loading…')).toHaveCount(0);
  await expect(page.getByLabel('About this view')).toContainText('every registered object');
  // After a hard load the first Tab stop is still the skip link, and the page has no detectable axe violation (WCAG 2.2 A and AA tags, as in U-01).
  await page.reload();
  await expect(page.getByText('Loading…')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(r.violations.map((v) => `${v.id} (${v.impact}): ${v.help} -> ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' ; ')}`), 'axe on the new dashboard').toEqual([]);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Skip to main content');
});

test('on a narrow screen the navigation stays reachable and the page does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 900 });
  await signIn(page, 'demo-requester');
  await navLink(page, 'Dashboard').click();
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Outbox' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'horizontal overflow in px').toBeLessThanOrEqual(1);
});

test('the top bar is equally compact on every route, the sidebar and the page start directly below it, and the wide pages fill the width', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await signIn(page, 'demo-requester');
  const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!;
  const heights: number[] = [];
  for (const [link, heading] of [['Dashboard', 'Dashboard'], ['Requests', 'Requests'], ['Approvals', 'Approval queue'], ['Limitations', 'Limitations'], ['Outbox', 'Demonstration outbox']] as const) {
    await navLink(page, link).click();
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    await expect(page.getByText('Loading…')).toHaveCount(0);
    const header = await box('header.topbar');
    const side = await box('aside.sidebar');
    const main = await box('main#main');
    heights.push(Math.round(header.height));
    expect(header.height, `header height on ${link}`).toBeLessThan(90);
    expect(Math.abs(side.y - (header.y + header.height)), `sidebar starts below the header on ${link}`).toBeLessThanOrEqual(1);
    expect(Math.abs(main.y - (header.y + header.height)), `page starts below the header on ${link}`).toBeLessThanOrEqual(1);
  }
  expect(new Set(heights).size, `one header height on every route: ${heights.join(', ')}`).toBe(1);
  // The dashboard and the requests list fill the space after the sidebar, with the same gutter on both sides of the page.
  for (const [link, selector] of [['Dashboard', '.hero'], ['Requests', 'table.request-rows']] as const) {
    await navLink(page, link).click();
    await expect(page.getByText('Loading…')).toHaveCount(0);
    const main = await box('main#main');
    const content = await box(selector);
    expect(main.x + main.width - (content.x + content.width), `right gutter of the content on ${link}`).toBeLessThanOrEqual(40);
    expect(content.x - main.x, `left gutter on ${link}`).toBeLessThanOrEqual(40);
  }
  // The audit card has room, and nothing makes the page scroll sideways at any width.
  await navLink(page, 'Dashboard').click();
  expect((await box('.dash-side')).width).toBeGreaterThanOrEqual(352);
  for (const width of [1280, 1024, 800, 480]) {
    await page.setViewportSize({ width, height: 900 });
    for (const link of ['Dashboard', 'Requests']) {
      await navLink(page, link).click();
      await expect(page.getByText('Loading…')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `horizontal overflow on ${link} at ${width}px`).toBeLessThanOrEqual(1);
    }
  }
});

test('Platform: About us and Contact open from the sidebar, link to each other, and are static, accessible and responsive', async ({ page }) => {
  await signIn(page, 'demo-requester');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('link', { name: 'About us' }).click();
  await expect(page.getByRole('heading', { name: 'About PurposeGovGate', level: 1 })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'About us' })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link', { name: 'Contact', exact: true })).not.toHaveAttribute('aria-current', 'page');
  for (const step of ['Registered only', 'Purpose declared', 'Policy evaluated', 'Human decides', 'Bounded execution', 'Evidence kept']) await expect(page.getByRole('heading', { name: step, level: 3 })).toBeVisible();
  await expect(page.getByText('A request that policy allows needs no approval')).toBeVisible();
  const scan = async (where: string) => {
    await page.waitForLoadState('networkidle');
    const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    expect(r.violations.map((v) => `${v.id} (${v.impact}): ${v.help} -> ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' ; ')}`), `axe on ${where}`).toEqual([]);
  };
  await scan('About us');
  await page.getByRole('link', { name: 'Contact the team' }).click();
  await expect(page.getByRole('heading', { name: 'Contact and support', level: 1 })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Contact', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('No response time, support hours or service level is stated for these addresses.')).toBeVisible();
  // Exactly the two approved addresses, as mailto links; still no form or field.
  await expect(page.getByRole('main').getByRole('link', { name: 'support@purposegovgate.com' })).toHaveAttribute('href', 'mailto:support@purposegovgate.com');
  await expect(page.getByRole('main').getByRole('link', { name: 'security@purposegovgate.com' })).toHaveAttribute('href', 'mailto:security@purposegovgate.com');
  await expect(page.locator('main a[href^="mailto:"]')).toHaveCount(2);
  await expect(page.locator('main form, main input, main textarea')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Governance actions' })).toHaveCount(0); // a plain requester has no Governance navigation item
  await scan('Contact');
  await page.getByRole('link', { name: 'About the gate' }).click();
  await expect(page.getByRole('heading', { name: 'About PurposeGovGate', level: 1 })).toBeVisible();
  // Keyboard: the skip link is still the first stop on the new pages after a hard load.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'About PurposeGovGate', level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Skip to main content');
  // Narrow screens: the cards stack and the page does not scroll sideways.
  for (const width of [1280, 800, 480]) {
    await page.setViewportSize({ width, height: 900 });
    for (const link of ['About us', 'Contact']) {
      await nav.getByRole('link', { name: link, exact: true }).click();
      await expect(page.locator('main h1')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `horizontal overflow on ${link} at ${width}px`).toBeLessThanOrEqual(1);
    }
  }
  await page.setViewportSize({ width: 480, height: 900 });
  const cards = page.locator('.cards-2 > section');
  await expect(cards).toHaveCount(2);
  const [a, b] = [await cards.nth(0).boundingBox(), await cards.nth(1).boundingBox()];
  expect(b!.y, 'the two cards are stacked on a narrow screen').toBeGreaterThan(a!.y + a!.height - 1);
});

test('an Administrator sees the Governance actions link on Contact, the same gating as the sidebar', async ({ page }) => {
  await signIn(page, 'demo-admin');
  await navLink(page, 'Contact').click();
  await expect(page.getByRole('heading', { name: 'Contact and support', level: 1 })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'Governance actions' })).toHaveAttribute('href', '#/governance');
});

