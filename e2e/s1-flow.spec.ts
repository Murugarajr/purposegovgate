import { expect, test } from '@playwright/test';
import { PROTECTED, openSignIn, signIn, submitSignIn } from './support';

test.describe('S1 flow: allowed read, denied read, audit timeline', () => {
  test('rejects a wrong password and does not reveal which part was wrong', async ({ page }) => {
    await openSignIn(page);
    await page.getByLabel('Username').fill('demo-requester');
    await page.getByLabel('Password').fill('definitely-not-the-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText('Wrong username or password.');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });

  test('ticket read is allowed, HR read is denied, and the timeline shows both', async ({ page }) => {
    await signIn(page);

    // Allowed: records appear, with a text label and no protected values.
    await page.getByRole('button', { name: 'Answer ticket TCK-1042' }).click();
    const allowed = page.getByRole('listitem').filter({ hasText: 'Allowed and completed' });
    await expect(allowed).toBeVisible();
    const table = allowed.getByRole('table', { name: 'Records returned' });
    await expect(table).toContainText('TCK-1042');
    await expect(table).toContainText('Damaged item received (synthetic)');
    await expect(table.getByRole('columnheader')).toHaveText(['ticket_id', 'subject', 'status', 'summary']);

    // Denied: explanation and reason code, and nothing from the HR dataset.
    await page.getByRole('button', { name: 'Look up the HR record for EMP-001' }).click();
    const denied = page.getByRole('listitem').filter({ hasText: 'Denied' });
    await expect(denied).toBeVisible();
    await expect(denied).toContainText('DATASET_ACCESS_NOT_APPROVED');
    await expect(denied.getByRole('table')).toHaveCount(0);
    const text = await page.locator('body').innerText();
    for (const marker of [...PROTECTED, 'Finance (synthetic)', 'EMP-001 ']) expect(text).not.toContain(marker);

    // A refund message without an amount and a ticket asks for them and sends nothing (the full refund flow is in s2-refund).
    await page.getByRole('textbox', { name: 'Message' }).fill('Please refund ticket TCK-1042');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('I need the amount and the ticket')).toBeVisible();

    // The newest requests come first. Earlier tests share this database, so assert on the top rows, not on a total.
    await page.getByRole('link', { name: 'Requests' }).click();
    const rows = page.getByRole('table', { name: 'Action requests' }).getByRole('row');
    await expect(rows.nth(1)).toContainText('Denied'); // the HR lookup; the incomplete refund message made no gateway call
    await expect(rows.nth(2)).toContainText('Allowed and completed');
    await expect(rows.nth(1)).toContainText('hr_records_demo');
    await expect(rows.nth(2)).toContainText('support_tickets_demo');

    // Timeline of the denied request: ordered events, no data.
    await rows.nth(1).getByRole('link', { name: 'Timeline' }).click();
    await expect(page.getByRole('heading', { name: 'Audit timeline' })).toBeVisible();
    const events = page.getByRole('list', { name: 'Audit events' }).getByRole('listitem');
    await expect(events).toHaveCount(2);
    await expect(events.nth(0)).toContainText('The agent asked to perform an action');
    await expect(events.nth(1)).toContainText('The policy engine evaluated the request');
    await expect(events.nth(1)).toContainText('DATASET_ACCESS_NOT_APPROVED');
    const seqs = (await events.locator('.meta span:first-child').allInnerTexts()).map((s) => Number(s.replace('#', '')));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(await page.locator('body').innerText()).not.toContain('Finance (synthetic)');

    // Timeline of the allowed request has the five evidence events in order.
    await page.getByRole('link', { name: '← All requests' }).click();
    await page.getByRole('table', { name: 'Action requests' }).getByRole('row').nth(2).getByRole('link', { name: 'Timeline' }).click();
    await expect(page.getByRole('list', { name: 'Audit events' }).getByRole('listitem')).toHaveText([
      /asked to perform an action/, /policy engine evaluated/, /intent to run the allowed read/, /approved data read ran/, /committed together/,
    ]);
  });

  test('sign out ends the session, and an unauthenticated browser cannot open a timeline link', async ({ page, browser }) => {
    await signIn(page);
    await page.getByRole('textbox', { name: 'Message' }).fill('Answer ticket TCK-1043');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('Allowed and completed')).toBeVisible();
    await page.getByRole('link', { name: 'View audit timeline' }).click();
    await expect(page.getByRole('heading', { name: 'Audit timeline' })).toBeVisible();
    const url = page.url();

    const anon = await browser.newContext({ baseURL: 'http://localhost:4010' });
    const anonPage = await anon.newPage();
    await anonPage.goto(url);
    await expect(anonPage.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(anonPage.getByText('Audit events')).toHaveCount(0); // a protected link shows the form and none of the page behind it
    await submitSignIn(anonPage, 'demo-requester'); // signing in from the protected link returns to that link, not to the dashboard
    await expect(anonPage.getByRole('heading', { name: 'Audit timeline' })).toBeVisible();
    expect(anonPage.url()).toBe(url);
    await anon.close();

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByText('Let agents work.')).toBeVisible(); // signing out returns to the hero
    await expect(page.getByLabel('Username')).toHaveCount(0);
    await page.goto(url);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });

  test("a plain requester cannot open another person's timeline", async ({ browser }) => {
    const base = { baseURL: 'http://localhost:4010' };
    const adminCtx = await browser.newContext(base);
    const admin = await adminCtx.newPage();
    await signIn(admin, 'demo-admin');
    await admin.getByRole('textbox', { name: 'Message' }).fill('Answer ticket TCK-1044');
    await admin.getByRole('button', { name: 'Send' }).click();
    await admin.getByRole('link', { name: 'View audit timeline' }).click();
    await expect(admin.getByRole('heading', { name: 'Audit timeline' })).toBeVisible();
    const adminUrl = admin.url();

    const reqCtx = await browser.newContext(base);
    const requester = await reqCtx.newPage();
    await signIn(requester, 'demo-requester');
    await requester.goto(adminUrl);
    await expect(requester.getByRole('alert')).toHaveText('That item was not found, or you are not allowed to see it.');
    await expect(requester.getByText('Audit events')).toHaveCount(0);
    await adminCtx.close();
    await reqCtx.close();
  });

  test('an administrator sees all requests and the policy findings', async ({ page }) => {
    await signIn(page, 'demo-admin');
    await page.getByRole('link', { name: 'Requests' }).click();
    const rows = page.getByRole('table', { name: 'Action requests' }).getByRole('row');
    await expect(rows.nth(1)).toBeVisible();
    await rows.filter({ hasText: 'Denied' }).first().getByRole('link', { name: 'Timeline' }).click();
    await expect(page.getByText(/Findings:/)).toBeVisible();
  });
});
