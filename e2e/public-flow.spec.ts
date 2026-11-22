import { expect, test, type Browser, type Page } from '@playwright/test';
import { PROTECTED, signIn, signInDialog, submitSignIn } from './support';
// The public browsing flow. A signed-out visitor browses the landing page, About us, Contact and Limitations in the public frame; the demo entry points ("Try the demo", "Open demo",
// "Demo console") open a sign-in dialog over the current page; signing in there opens the Demo console. Every other address needs a session and shows the standalone sign-in form at that
// address. Nothing here changes an authorization rule: the server checks the session (and the role) on every data call, and this spec checks that it still does.
// What this spec writes (all in the disposable e2e database): sign-in sessions and one failed sign-in for an account that does not exist. No request, refund, draft or outbox row.
const BASE = { baseURL: 'http://localhost:4010' };
const DATA = /\/api\/v1\/(dashboard|audit|requests|approval-tasks|outbox|governance|monitoring|agents|assets|limitations|demo)/;
const PUBLIC_NAV = ['Home', 'About us', 'Contact', 'Limitations', 'Demo console'];
const PUBLIC_PAGES = [['#/', 'PurposeGovGate'], ['#/about', 'About PurposeGovGate'], ['#/contact', 'Contact and support'], ['#/limitations', 'Limitations']] as const;
/** Records every API response this page receives, as "METHOD /path status". */
function recordApi(page: Page): string[] {
  const seen: string[] = [];
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/')) seen.push(`${r.request().method()} ${u.pathname} ${r.status()}`);
  });
  return seen;
}
async function fresh(browser: Browser, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ ...BASE, viewport });
  return { ctx, page: await ctx.newPage() };
}
const mainNav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const banner = (page: Page) => page.getByRole('banner');
/** The accessible text of the focused element. */
const focused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.innerText?.trim() ?? document.activeElement?.id ?? '');
const focusInDialog = (page: Page) => page.evaluate(() => !!document.querySelector('dialog[open]')?.contains(document.activeElement));
/** Header geometry: whether the actions sit on a row below the brand, and the line count of each action label. */
const header = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector('header.topbar')!;
    const brand = bar.querySelector('.brand')!.getBoundingClientRect();
    const actions = bar.querySelector('.topbar-actions')!.getBoundingClientRect();
    const lines = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size; };
    return { twoRows: actions.top >= brand.bottom - 0.5, labels: [...bar.querySelectorAll('.topbar-actions a, .topbar-actions button')].map((e) => ({ text: (e as HTMLElement).innerText.trim(), lines: lines(e) })), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });

test('signed out, the public pages render in the public frame and request no data', async ({ browser }) => {
  const { ctx, page } = await fresh(browser);
  const api = recordApi(page);
  for (const [hash, heading] of PUBLIC_PAGES) {
    await page.goto(`/${hash}`);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    await expect(mainNav(page).getByRole('link')).toHaveText(PUBLIC_NAV);
    await expect(banner(page).getByRole('link', { name: 'Open demo' })).toHaveAttribute('href', '#/demo');
    await expect(banner(page).getByRole('link', { name: 'Sign in', exact: true })).toHaveAttribute('href', '#/signin');
    await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
    await expect(signInDialog(page)).toHaveCount(0); // never opened on its own
    await page.reload();
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    await expect(signInDialog(page)).toHaveCount(0);
    const body = await page.locator('body').innerText();
    for (const p of PROTECTED) expect(body, `${p} on ${hash}`).not.toContain(p);
  }
  // The landing page: the hero with "Try the demo", the AI-art caption, and the static overview (descriptions only).
  await page.goto('/');
  await expect(page.getByText('Let agents work.')).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'Try the demo' })).toHaveAttribute('href', '#/demo');
  await expect(page.getByRole('figure', { name: 'Hero illustration and circuit background are AI-generated.' })).toBeVisible();
  const overview = page.getByRole('region', { name: 'What’s in the demo' });
  await expect(overview.getByRole('heading', { level: 3 })).toHaveText(['Dashboard', 'Approvals', 'Requests', 'Audit search', 'Outbox']);
  await expect(overview.getByText('Static overview')).toBeVisible();
  await expect(overview.getByRole('link')).toHaveCount(0);
  for (const text of ['Approval queue', 'Refresh', 'Recent audit events', 'Governance', 'Monitoring']) await expect(page.getByRole('main').getByText(text, { exact: true })).toHaveCount(0);
  // Limitations: the static list, and the note that live exception notices need a session.
  await page.goto('/#/limitations');
  await expect(page.getByRole('region', { name: 'Limitations', exact: true }).getByRole('listitem')).not.toHaveCount(0);
  await expect(page.getByText('Exception notices derived from the live demonstration environment are shown only after you sign in.')).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(api.filter((a) => DATA.test(a)), `data endpoints requested while signed out: ${api.join(' | ')}`).toEqual([]);
  expect(api.filter((a) => !/^GET \/api\/v1\/session 401$/.test(a)), `API calls other than the session probe: ${api.join(' | ')}`).toEqual([]);
  await ctx.close();
});

test('each demo entry point opens the sign-in dialog over the current page; Close and Escape keep the page and its address, and return focus', async ({ browser }) => {
  const { ctx, page } = await fresh(browser);
  const api = recordApi(page);
  const entries = [
    ['#/', 'Try the demo', () => page.getByRole('main').getByRole('link', { name: 'Try the demo' }), 'PurposeGovGate', 'close'],
    ['#/about', 'Open demo', () => banner(page).getByRole('link', { name: 'Open demo' }), 'About PurposeGovGate', 'escape'],
    ['#/limitations', 'Demo console', () => mainNav(page).getByRole('link', { name: 'Demo console' }), 'Limitations', 'close'],
    ['#/contact', 'Demo console', () => mainNav(page).getByRole('link', { name: 'Demo console' }), 'Contact and support', 'escape'],
  ] as const;
  for (const [hash, name, control, heading, how] of entries) {
    await page.goto(`/${hash}`);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    const url = page.url();
    await control().focus();
    await page.keyboard.press('Enter'); // keyboard activation; a mouse click goes through the same handler (below)
    await expect(signInDialog(page)).toBeVisible();
    expect(page.url(), `${name} on ${hash} must not navigate`).toBe(url);
    await expect(page.locator('#dialog-username')).toBeFocused(); // initial focus: Username
    // Focus stays inside the dialog: forward to the Sign in button, then back past Username to Close.
    for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      expect(await focusInDialog(page), `focus inside the dialog after ${key}`).toBe(true);
    }
    expect(await focused(page)).toBe('Close');
    if (how === 'close') await signInDialog(page).getByRole('button', { name: 'Close sign-in' }).click();
    else await page.keyboard.press('Escape');
    await expect(signInDialog(page)).toHaveCount(0);
    expect(page.url()).toBe(url);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    expect(await focused(page), `focus returns to "${name}" after ${how}`).toBe(name);
  }
  // A mouse click opens it too, and a second dismissal leaves the page as it was.
  await page.goto('/');
  await banner(page).getByRole('link', { name: 'Open demo' }).click();
  await expect(signInDialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(signInDialog(page)).toHaveCount(0);
  await expect(page.getByText('Let agents work.')).toBeVisible();
  expect(api.filter((a) => DATA.test(a))).toEqual([]);
  await ctx.close();
});

test('a failed sign-in is shown inside the dialog, which stays open', async ({ browser }) => {
  const { ctx, page } = await fresh(browser);
  await page.goto('/');
  await banner(page).getByRole('link', { name: 'Open demo' }).click();
  const dialog = signInDialog(page);
  await dialog.getByLabel('Username').fill('no-such-person'); // an account that does not exist: no real account's lockout counter is touched
  await dialog.getByLabel('Password').fill('not-a-password');
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Wrong username or password.');
  await expect(dialog).toBeVisible();
  expect(page.url()).toMatch(/\/(#\/)?$/);
  await ctx.close();
});

test('signing in from the dialog opens the Demo console directly', async ({ browser }) => {
  const { ctx, page } = await fresh(browser);
  await page.goto('/#/about');
  await banner(page).getByRole('link', { name: 'Open demo' }).click();
  await submitSignIn(page, 'demo-requester');
  await expect(page.getByRole('heading', { name: 'Demo console', level: 1 })).toBeVisible();
  expect(page.url()).toMatch(/#\/demo$/);
  await expect(signInDialog(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await ctx.close();
});

test('signed in, every demo entry point opens the Demo console at once, without a dialog', async ({ browser }) => {
  const { ctx, page } = await fresh(browser);
  await signIn(page, 'demo-requester');
  const toConsole = async (click: () => Promise<void>) => {
    await click();
    await expect(page.getByRole('heading', { name: 'Demo console', level: 1 })).toBeVisible();
    expect(page.url()).toMatch(/#\/demo$/);
    await expect(signInDialog(page)).toHaveCount(0);
  };
  await mainNav(page).getByRole('link', { name: 'Dashboard', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  await toConsole(() => page.getByRole('main').getByRole('link', { name: 'Try the demo' }).click());
  await mainNav(page).getByRole('link', { name: 'About us' }).click();
  await toConsole(() => banner(page).getByRole('link', { name: 'Open demo' }).click());
  await mainNav(page).getByRole('link', { name: 'Limitations' }).click();
  await toConsole(() => mainNav(page).getByRole('link', { name: 'Demo console' }).click());
  // #/ stays the signed-in alias of the console.
  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: 'Demo console', level: 1 })).toBeVisible();
  await ctx.close();
});

test('a direct visit to #/demo without a session shows the standalone sign-in form, not the dialog, and signing in opens the console there', async ({ browser }) => {
  const { ctx, page } = await fresh(browser);
  const api = recordApi(page);
  await page.goto('/#/demo');
  await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible();
  await expect(signInDialog(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Demo console' })).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  expect(api.filter((a) => DATA.test(a))).toEqual([]);
  await submitSignIn(page, 'demo-requester');
  await expect(page.getByRole('heading', { name: 'Demo console', level: 1 })).toBeVisible();
  expect(page.url()).toMatch(/#\/demo$/);
  await ctx.close();
});

test('the standalone #/signin page (the fallback) also signs in to the Demo console', async ({ browser }) => {
  const { ctx, page } = await fresh(browser);
  await page.goto('/');
  await banner(page).getByRole('link', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible();
  expect(page.url()).toMatch(/#\/signin$/);
  await submitSignIn(page, 'demo-requester');
  await expect(page.getByRole('heading', { name: 'Demo console', level: 1 })).toBeVisible();
  expect(page.url()).toMatch(/#\/demo$/);
  await ctx.close();
});

for (const [hash, heading] of [['#/dashboard', 'Dashboard'], ['#/approvals', 'Approval queue'], ['#/requests', 'Requests'], ['#/audit', 'Audit search'], ['#/outbox', 'Demonstration outbox']] as const) {
  test(`a protected address (${hash}) shows the sign-in form and no data, and signing in returns to that address`, async ({ browser }) => {
    const { ctx, page } = await fresh(browser);
    const api = recordApi(page);
    await page.goto(`/${hash}`);
    await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    expect(api.filter((a) => DATA.test(a)), `data endpoints requested while signed out: ${api.join(' | ')}`).toEqual([]);
    await submitSignIn(page, 'demo-requester');
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    expect(page.url()).toContain(hash);
    await ctx.close();
  });
}

test('role restrictions still apply: a requester sent to #/governance signs in and the server refuses the view', async ({ browser }) => {
  const { ctx, page } = await fresh(browser);
  await page.goto('/#/governance');
  await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible();
  await submitSignIn(page, 'demo-requester');
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Governance actions' })).toHaveCount(0);
  await expect(mainNav(page).getByRole('link', { name: 'Governance' })).toHaveCount(0);
  await expect(mainNav(page).getByRole('link', { name: /Monitoring/ })).toHaveCount(0);
  expect((await page.request.get('/api/v1/governance/state')).status()).toBe(403);
  await ctx.close();
});

test('signing out removes the protected view and returns to the public landing page', async ({ browser }) => {
  const { ctx, page } = await fresh(browser);
  await signIn(page, 'demo-requester');
  await mainNav(page).getByRole('link', { name: 'Requests' }).click();
  await expect(page.getByRole('heading', { name: 'Requests', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('Let agents work.')).toBeVisible();
  await expect(mainNav(page).getByRole('link')).toHaveText(PUBLIC_NAV);
  await expect(page.getByRole('heading', { name: 'Requests', level: 1 })).toHaveCount(0);
  expect((await page.request.get('/api/v1/session')).status()).toBe(401);
  await page.goBack(); // back to #/requests: it now asks for sign-in
  await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Requests', level: 1 })).toHaveCount(0);
  await ctx.close();
});

test('when the session ends while a protected view is open, the view is removed and the same address asks for sign-in again', async ({ browser }) => {
  const { ctx, page } = await fresh(browser);
  await signIn(page, 'demo-requester');
  await mainNav(page).getByRole('link', { name: 'Requests' }).click();
  await expect(page.getByRole('heading', { name: 'Requests', level: 1 })).toBeVisible();
  const url = page.url();
  await ctx.clearCookies(); // the session cookie is gone, as if it had expired
  await page.getByRole('main').getByRole('button', { name: 'Refresh' }).click(); // the next data call is answered 401 "unauthenticated"
  await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Requests', level: 1 })).toHaveCount(0);
  await expect(mainNav(page)).toHaveCount(0);
  expect(page.url()).toBe(url);
  await submitSignIn(page, 'demo-requester');
  await expect(page.getByRole('heading', { name: 'Requests', level: 1 })).toBeVisible();
  await ctx.close();
});

test('at 390px the public header uses two rows, nothing overflows, and the dialog fits and works', async ({ browser }) => {
  const { ctx, page } = await fresh(browser, { width: 390, height: 844 });
  for (const [hash, heading] of PUBLIC_PAGES) {
    await page.goto(`/${hash}`);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    const h = await header(page);
    expect(h.twoRows, `two header rows on ${hash}`).toBe(true);
    expect(h.labels).toEqual([{ text: 'Open demo', lines: 1 }, { text: 'Sign in', lines: 1 }]);
    expect(h.overflow, `horizontal overflow on ${hash}`).toBeLessThanOrEqual(1);
  }
  await page.goto('/');
  await banner(page).getByRole('link', { name: 'Open demo' }).click();
  const dialog = signInDialog(page);
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  await expect(dialog.getByRole('button', { name: 'Sign in' })).toBeInViewport();
  expect((await header(page)).overflow).toBeLessThanOrEqual(1);
  await submitSignIn(page, 'demo-requester');
  await expect(page.getByRole('heading', { name: 'Demo console', level: 1 })).toBeVisible();
  const signedIn = await header(page);
  expect(signedIn.twoRows).toBe(true);
  expect(signedIn.labels).toEqual([{ text: 'Open demo', lines: 1 }, { text: 'Sign out', lines: 1 }]);
  expect(signedIn.overflow).toBeLessThanOrEqual(1);
  await ctx.close();
});

test('at desktop width the public header is one row and the hero renders', async ({ browser }) => {
  const { ctx, page } = await fresh(browser, { width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByText('Let agents work.')).toBeVisible();
  const h = await header(page);
  expect(h.twoRows).toBe(false);
  expect(h.overflow).toBeLessThanOrEqual(1);
  await expect.poll(() => page.evaluate(() => (document.querySelector('.hero-art-img') as HTMLImageElement | null)?.naturalWidth ?? 0)).toBe(1200);
  await banner(page).getByRole('link', { name: 'Open demo' }).click();
  const box = (await signInDialog(page).boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(26 * 16 + 1);
  await page.keyboard.press('Escape');
  await ctx.close();
});

test('without a session the API still answers 401', async ({ request }) => {
  for (const path of ['/api/v1/session', '/api/v1/dashboard', '/api/v1/requests', '/api/v1/audit?limit=8', '/api/v1/approval-tasks', '/api/v1/outbox', '/api/v1/limitations', '/api/v1/governance/state']) {
    expect((await request.get(path)).status(), `GET ${path}`).toBe(401);
  }
});
