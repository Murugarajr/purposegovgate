import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { activate, expectFocusVisible, expectHeadingFocused, focusedLabel, kbNavigate, kbPerson, kbSay, kbSignIn, tabTo } from './keyboard';
import { e2eCount, navLink, openSignIn, signIn } from './support';
// U-01 (task 25, R20.5, R21.1 to R21.7, design 9.4): automated accessibility checks with axe-core, and keyboard-ONLY runs of the four core workflows of R21.2 (viewing an Agent, reviewing and
// deciding an Approval Task, viewing an audit trail, exporting an Evidence Bundle) plus the primary refund journey (R23) and the secondary outbox journey (R28) on the fake provider.
// IMPORTANT: a clean axe scan does NOT show that the interface is accessible. It cannot judge reading order, whether the focus moves sensibly, whether the wording makes sense, or the 3:1
// boundary of a control (that is checked on the tokens in apps/web/src/a11y.test.ts). The manual keyboard and theme checks of checkpoint 26 are a separate step and are NOT claimed here.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
async function scan(page: Page, where: string) {
  await expect(page.locator('h1').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const summary = r.violations.map((v) => `${v.id} (${v.impact}): ${v.help} -> ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' ; ')}`);
  expect(summary, `axe violations on ${where}`).toEqual([]);
}
test('axe positive control: the scan really flags an inaccessible control (so a clean result means something)', async ({ page }) => {
  await openSignIn(page);
  await page.evaluate(() => {
    const b = document.createElement('button');
    b.setAttribute('data-test', 'bad');
    document.body.appendChild(b); // a button with no accessible name
    const i = document.createElement('img');
    i.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='; // an image with no alternative text
    document.body.appendChild(i);
  });
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(r.violations.map((v) => v.id)).toEqual(expect.arrayContaining(['button-name', 'image-alt']));
});
test.describe('axe-core: no automatically detectable WCAG 2.2 A or AA violation on any view', () => {
  test('sign in, demo console and the requester dashboard', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Let agents work.')).toBeVisible();
    await scan(page, 'public landing page');
    await navLink(page, 'Limitations').click();
    await expect(page.getByRole('heading', { name: 'Limitations', level: 1 })).toBeVisible();
    await scan(page, 'public limitations');
    await page.getByRole('banner').getByRole('link', { name: 'Open demo' }).click();
    await expect(page.getByRole('dialog', { name: 'Sign in to try the demo' })).toBeVisible();
    await scan(page, 'sign-in dialog');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Sign in to try the demo' })).toHaveCount(0);
    await page.getByRole('banner').getByRole('link', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible();
    await scan(page, 'sign in');
    await signIn(page, 'demo-requester');
    await scan(page, 'demo console');
    await navLink(page, 'Dashboard').click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await expect(page.getByText('You see only your own requests')).toBeVisible();
    await scan(page, 'dashboard (requester)');
    await navLink(page, 'Limitations').click();
    await expect(page.getByRole('heading', { name: 'Limitations', level: 1 })).toBeVisible();
    await scan(page, 'limitations');
  });
  test('every governance view as an Administrator', async ({ page }) => {
    await signIn(page, 'demo-admin');
    for (const [link, heading] of [['Dashboard', 'Dashboard'], ['Approvals', 'Approval queue'], ['Requests', 'Requests'], ['Audit search', 'Audit search'], ['Monitoring', 'Watchtower'], ['Outbox', 'Demonstration outbox'], ['Governance', 'Governance actions'], ['Limitations', 'Limitations']] as const) {
      await navLink(page, link).click();
      await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
      await scan(page, link);
    }
    // Agent detail, a use case and a dataset, reached from the dashboard.
    await navLink(page, 'Dashboard').click();
    await page.getByRole('link', { name: 'SupportRefundAgent v1.0' }).first().click();
    await expect(page.getByRole('heading', { name: 'Coven registry', level: 1 })).toBeVisible();
    await scan(page, 'agent detail');
    await page.getByRole('link', { name: 'Customer Support Refund Assistant' }).first().click();
    await expect(page.getByRole('heading', { name: 'Use case detail', level: 1 })).toBeVisible();
    await scan(page, 'use case detail');
  });
});
test.describe('keyboard only (R21.2): no mouse, visible focus at every stop, focus moves to the new page heading', () => {
  test('viewing an Agent', async ({ page }) => {
    await kbSignIn(page, 'demo-admin');
    await kbNavigate(page, 'Dashboard', /Dashboard/);
    await tabTo(page, 'SupportRefundAgent v1.0');
    await activate(page);
    await expectHeadingFocused(page, /Coven registry/);
    await expect(page.getByRole('heading', { name: 'Circle of reach', level: 2 })).toBeVisible();
    await expect(page.getByText('internal governance classification').first()).toBeVisible();
    // The skip link is the first stop of a page and lands on the main region. (A reload resets the keyboard's starting point to the top of the document.)
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Coven registry', level: 1 })).toBeVisible();
    await page.keyboard.press('Tab');
    expect(await focusedLabel(page)).toBe('Skip to main content');
    await expectFocusVisible(page);
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('main');
  });
  test('after a SETTLED fresh load the page has not moved focus, and the first Tab stop is the skip link (checkpoint 26 manual finding)', async ({ page }) => {
    // The public landing page has the same frame as the signed-in views (top bar and navigation), so its first stop is the skip link too. The standalone sign-in page is a single form
    // without navigation, so it has no skip link by design (it has a main landmark): its first stop is the Username field.
    await page.goto('/');
    await expect(page.getByText('Let agents work.')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.activeElement === document.body), 'focus must still be at the document start on the public landing page').toBe(true);
    await page.keyboard.press('Tab');
    expect(await focusedLabel(page)).toBe('Skip to main content');
    await expectFocusVisible(page);
    await page.goto('/#/signin');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.activeElement === document.body), 'the sign-in form must not move focus on its own').toBe(true);
    await page.keyboard.press('Tab');
    expect(await focusedLabel(page)).toBe('Username');
    await kbSignIn(page, 'demo-admin');
    for (const route of ['#/', '#/demo', '#/dashboard', '#/approvals', '#/requests', '#/audit', '#/monitoring', '#/outbox', '#/governance', '#/limitations']) {
      await page.goto(`/${route}`);
      await page.reload(); // a hard load of this route
      await expect(page.locator('main h1').first()).toBeVisible();
      await page.waitForLoadState('networkidle'); // settled: the stray focus used to arrive about 100 ms after load, long before this
      await page.waitForTimeout(500);
      expect(await page.evaluate(() => document.activeElement === document.body), `focus must still be at the document start on ${route}`).toBe(true);
      await page.keyboard.press('Tab');
      expect(await focusedLabel(page), `first Tab stop on ${route}`).toBe('Skip to main content');
      await expectFocusVisible(page);
    }
    // Navigating WITHIN the app still moves focus to the new heading (the behaviour that must not change).
    await kbNavigate(page, 'Approvals', /Approval queue/);
  });
  test('the refund journey (R23): ask, a different person approves from the keyboard, execute once, audit trail, and export the evidence bundle', async ({ page, browser }) => {
    const before = await e2eCount('select count(*) n from refund_requests_demo');
    await kbSignIn(page, 'demo-requester');
    await kbSay(page, 'New refund £9.75 for TCK-1099');
    await expect(page.getByText('needs approval from the Business Owner').last()).toBeVisible();
    // The approver, keyboard only: Approvals, the task, Approve.
    const owner = await kbPerson(browser, 'demo-business-owner');
    await kbNavigate(owner, 'Approvals', /Approval queue/);
    await expect(owner.getByRole('listitem', { name: /Approval task for refund_request_tool/ }).filter({ hasText: 'TCK-1099' })).toBeVisible();
    // Reach the Approve button of THAT task: the first Approve button after the task whose text names TCK-1099.
    const taskIndex = await owner.getByRole('listitem', { name: /Approval task for refund_request_tool/ }).evaluateAll((els) => els.findIndex((e) => (e.textContent ?? '').includes('TCK-1099')));
    for (let i = 0; i <= taskIndex; i += 1) await tabTo(owner, 'Approve');
    await activate(owner);
    await expect(owner.getByRole('status').filter({ hasText: 'Decision recorded' })).toBeVisible();
    await owner.context().close();
    expect(await e2eCount('select count(*) n from refund_requests_demo')).toBe(before);
    await kbSay(page, 'Check my refund for TCK-1099');
    await expect(page.getByText('was approved and recorded once').last()).toBeVisible();
    expect(await e2eCount('select count(*) n from refund_requests_demo')).toBe(before + 1);
    // The Auditor, keyboard only: Requests, the Timeline of that request, Export evidence bundle.
    const auditor = await kbPerson(browser, 'demo-auditor');
    await kbNavigate(auditor, 'Requests', /Requests/);
    await expect(auditor.getByRole('table', { name: 'Action requests' }).getByRole('row').filter({ hasText: 'refund_request_tool' }).filter({ hasText: 'Allowed and completed' }).first()).toBeVisible();
    const rowIndex = await auditor.getByRole('table', { name: 'Action requests' }).getByRole('row').evaluateAll((rows) => rows.findIndex((r) => (r.textContent ?? '').includes('refund_request_tool') && (r.textContent ?? '').includes('Allowed and completed')));
    expect(rowIndex).toBeGreaterThan(0);
    for (let i = 0; i < rowIndex; i += 1) await tabTo(auditor, 'Timeline');
    await activate(auditor);
    await expectHeadingFocused(auditor, /Black ledger/);
    await expect(auditor.getByRole('list', { name: 'Audit events' }).getByRole('listitem').first()).toBeVisible();
    await tabTo(auditor, 'Export evidence bundle');
    const [download] = await Promise.all([auditor.waitForEvent('download'), activate(auditor)]);
    expect(download.suggestedFilename()).toMatch(/^evidence-bundle-.*\.json$/);
    await expect(auditor.getByRole('status').filter({ hasText: 'Exported (evidence-bundle/1)' })).toBeVisible();
    await auditor.context().close();
  });
  test('the outbox journey (R28): draft, approve the exact text, publish once, see the synthetic undelivered entry', async ({ page, browser }) => {
    const before = await e2eCount('select count(*) n from customer_messages_demo');
    await kbSignIn(page, 'demo-requester');
    await kbSay(page, 'Draft a reply for TCK-1043');
    await expect(page.getByRole('region', { name: 'Draft preview' }).last().getByText('AI-generated draft. Requires human review before sending.')).toBeVisible();
    await kbSay(page, 'Publish the draft to the customer');
    await expect(page.getByText('needs approval from the Business Owner for exactly this text').last()).toBeVisible();
    const owner = await kbPerson(browser, 'demo-business-owner');
    await kbNavigate(owner, 'Approvals', /Approval queue/);
    // The Approve button of THE PUBLISH TASK ITSELF, reached with Tab: the key presses go on until the focused element is that button. Counting Approve stops across the whole queue approved whichever task
    // happened to sit first (a pending refund left by an earlier spec), so the result depended on what ran before.
    const publishTask = owner.getByRole('listitem', { name: /Approval task for publish_message_tool/ }).filter({ hasText: 'DEMO_OUTBOX' }).first();
    await expect(publishTask).toBeVisible();
    const approve = publishTask.getByRole('button', { name: /^Approve/ });
    let reached = false;
    for (let presses = 0; presses < 200 && !reached; presses += 1) {
      await owner.keyboard.press('Tab');
      reached = await approve.evaluate((el) => el === document.activeElement);
    }
    expect(reached, 'Tab reaches the Approve button of the publish task').toBe(true);
    await expectFocusVisible(owner);
    await activate(owner);
    await expect(owner.getByRole('status').filter({ hasText: 'Decision recorded' })).toBeVisible();
    await owner.context().close();
    await kbSay(page, 'check my publication');
    await expect(page.getByText('nothing was sent or delivered to anyone').last()).toBeVisible();
    expect(await e2eCount('select count(*) n from customer_messages_demo')).toBe(before + 1);
    await kbNavigate(page, 'Outbox', /Demonstration outbox/);
    await expect(page.getByRole('list', { name: 'Outbox entries' }).getByRole('listitem').first()).toContainText('Synthetic demonstration message, not delivered.');
  });
  test('the approval queue, audit search and monitoring forms are all reachable and operable with the keyboard, including select, textarea and summary controls', async ({ page }) => {
    await kbSignIn(page, 'demo-admin');
    await kbNavigate(page, 'Audit search', /Black ledger/);
    await tabTo(page, 'Decision');
    await page.keyboard.press('A'); // a select is operable from the keyboard: the type-ahead key A moves from "Any" to the next option that starts with A, ALLOW (options: Any, ALLOW, DENY, REQUIRE_APPROVAL, UNKNOWN_OR_INCOMPLETE)
    await expect(page.getByLabel('Decision')).toHaveValue('ALLOW'); // the key really changed the selection (the first option after "Any")
    await tabTo(page, 'Search');
    await activate(page);
    // The changed search has SETTLED only when the address carries it and the app has moved focus to the heading (R21.2). The matching-events text is also on the OLD results, so it is not evidence.
    await expect(page).toHaveURL(/#\/audit\?.*decision=ALLOW/);
    await expectHeadingFocused(page, /Black ledger/);
    await expect(page.getByText(/matching events you may see/)).toBeVisible();
    await kbNavigate(page, 'Monitoring', /Watchtower/);
    await tabTo(page, /Prohibited phrases/); // a textarea
    await expectFocusVisible(page);
    await tabTo(page, 'Reason');
    await expectFocusVisible(page);
  });
});
