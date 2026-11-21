import { expect, test, type Page } from '@playwright/test';
import { openSignIn, submitSignIn } from './support';
// The signed-out entry: the root URL shows the dashboard's own hero (no data, no session), "Demo sign in" opens the existing sign-in form, signing in from the hero opens the dashboard,
// a protected link shows the form and returns to that link after sign-in, and signing out returns to the hero. Nothing here changes any authorization rule.
// What this spec writes (all in the disposable e2e database): sign-in sessions only. No request, refund, draft or outbox row, and no wrong-password attempt (the lockout is not touched).
const BASE = { baseURL: 'http://localhost:4010' };
const DATA = /\/api\/v1\/(dashboard|audit|requests|approval-tasks|outbox|governance|monitoring|agents|assets)/;
/** Records every API response this page receives, as "METHOD /path status". */
function recordApi(page: Page): string[] {
  const seen: string[] = [];
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/')) seen.push(`${r.request().method()} ${u.pathname} ${r.status()}`);
  });
  return seen;
}

test('the signed-out root shows the hero, not the form, requests no data, and keeps the hero after a refresh', async ({ browser }) => {
  const ctx = await browser.newContext(BASE);
  const page = await ctx.newPage();
  const api = recordApi(page);
  await page.goto('/');
  await expect(page.getByText('Let agents work.')).toBeVisible();
  await expect(page.getByText('Make humans accountable')).toBeVisible();
  await expect(page.getByText('Every request is checked against the registered agent')).toBeVisible();
  // The small label above the title: PurposeGovGate on the public hero (the dashboard keeps "Dashboard").
  await expect(page.getByRole('heading', { name: 'PurposeGovGate', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toHaveCount(0);
  await expect(page.getByRole('figure', { name: 'Hero illustration and circuit background are AI-generated.' })).toBeVisible(); // the disclosure reaches the accessibility tree
  await expect(page.getByRole('banner').getByRole('link', { name: 'Demo sign in' })).toBeVisible();
  await expect(page.getByLabel('Username')).toHaveCount(0);
  // Nothing that needs a session is shown.
  for (const text of ['Approval queue', 'Refresh', 'Normal', 'Maintenance', 'Try the demo', 'Sign out', 'Recent audit events', 'Pending approvals']) await expect(page.getByText(text)).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  await page.reload();
  await expect(page.getByText('Let agents work.')).toBeVisible();
  await expect(page.getByLabel('Username')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  expect(api.filter((a) => DATA.test(a)), `data endpoints requested while signed out: ${api.join(' | ')}`).toEqual([]);
  await ctx.close();
});

test('"Demo sign in" opens the existing sign-in form, and Back returns to the hero', async ({ browser }) => {
  const ctx = await browser.newContext(BASE);
  const page = await ctx.newPage();
  await openSignIn(page); // asserts the hero first, then opens the form
  await expect(page.getByLabel('Username')).toBeVisible();
  await expect(page.getByLabel('Password')).toBeVisible();
  await expect(page.getByText('Let agents work.')).toHaveCount(0);
  await page.goBack();
  await expect(page.getByText('Let agents work.')).toBeVisible();
  await expect(page.getByLabel('Username')).toHaveCount(0);
  await ctx.close();
});

test('signing in from the hero opens the dashboard, and signing out returns to the hero and ends the session', async ({ browser }) => {
  const ctx = await browser.newContext(BASE);
  const page = await ctx.newPage();
  await openSignIn(page);
  await submitSignIn(page, 'demo-requester');
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  expect(page.url()).toMatch(/#\/dashboard$/);
  await expect(page.getByRole('figure', { name: 'Hero illustration and circuit background are AI-generated.' })).toBeVisible(); // the same disclosure on the signed-in dashboard
  await expect(page.getByRole('link', { name: /^Approval queue: \d+ waiting$/ })).toBeVisible(); // the dashboard's own hero, with its session data
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('Let agents work.')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  expect((await page.request.get('/api/v1/session')).status()).toBe(401);
  await page.reload();
  await expect(page.getByText('Let agents work.')).toBeVisible();
  await ctx.close();
});

for (const [hash, heading] of [['#/approvals', 'Approval queue'], ['#/requests', 'Requests'], ['#/limitations', 'Limitations']] as const) {
  test(`a protected link (${hash}) shows the sign-in form and no data, and signing in returns to that link`, async ({ browser }) => {
    const ctx = await browser.newContext(BASE);
    const page = await ctx.newPage();
    const api = recordApi(page);
    await page.goto(`/${hash}`);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByText('Let agents work.')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    expect(api.filter((a) => DATA.test(a)), `data endpoints requested while signed out: ${api.join(' | ')}`).toEqual([]);
    await submitSignIn(page, 'demo-requester');
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    expect(page.url()).toContain(hash);
    await ctx.close();
  });
}

test('without a session the API still answers 401', async ({ request }) => {
  for (const path of ['/api/v1/session', '/api/v1/dashboard', '/api/v1/requests', '/api/v1/audit?limit=8', '/api/v1/approval-tasks', '/api/v1/outbox']) {
    expect((await request.get(path)).status(), `GET ${path}`).toBe(401);
  }
});
