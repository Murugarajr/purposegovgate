import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { expectFocusVisible, focusedLabel } from './keyboard';
import { e2eCount, say, setE2eMaintenance, signIn } from './support';
// S6 (task 27.1, R29.10, R29.19, R21): the maintenance banner in a real browser. The environment is put into MAINTENANCE exactly as `reset start` does it (an owner transaction on pgg_e2e under
// the governance lock, via setE2eMaintenance) and ALWAYS put back. The banner is a status region before the skip link, it is not a tab stop, the skip link stays the first Tab stop, axe finds nothing, a
// refused action shows the banner without a reload, and views stay readable.
test.describe.configure({ mode: 'serial' });
test.afterEach(async () => {
  await setE2eMaintenance(false);
});
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

test('maintenance: a banner on every page, no new tab stop, the skip link is still first, nothing detectable by axe, a refused action explains itself, and it goes away when maintenance ends', async ({ page }) => {
  await signIn(page, 'demo-requester');
  const banner = page.locator('.maintenance-banner');
  await expect(banner).toHaveCount(0); // NORMAL: no banner

  // The operator starts a reset while this person is signed in. A change they try is refused, and the banner appears without a reload.
  await setE2eMaintenance(true);
  const before = await e2eCount('select count(*) n from action_requests');
  await say(page, 'New refund £5.00 for TCK-1042');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Maintenance mode.');
  await expect(banner).toContainText('does not survive'); // the audit-history statement (S6 amendment 10)
  expect(await e2eCount('select count(*) n from action_requests')).toBe(before); // nothing was created

  // A fresh load reads the flag from the session: banner on a hard load, role status, not focusable.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Demo console' })).toBeVisible();
  await expect(banner).toBeVisible();
  expect(await banner.getAttribute('role')).toBe('status');
  expect(await banner.getAttribute('tabindex')).toBeNull();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press('Tab');
  expect(await focusedLabel(page)).toBe('Skip to main content'); // the banner added no tab stop before it
  await expectFocusVisible(page);
  expect(await page.evaluate(() => !!document.activeElement?.closest('.maintenance-banner'))).toBe(false);

  // Accessibility scan with the banner present, on two pages. A clean scan is not proof of accessibility (see U-01).
  for (const route of ['#/', '#/dashboard']) {
    await page.goto(`/${route}`);
    await page.reload();
    await expect(page.locator('main h1').first()).toBeVisible();
    await expect(banner).toBeVisible();
    await page.waitForLoadState('networkidle');
    const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    expect(r.violations.map((v) => `${v.id}: ${v.help}`), `axe on ${route}`).toEqual([]);
  }

  // Read-only views still work in maintenance.
  await page.goto('/#/dashboard');
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByText('Loading…')).toHaveCount(0);

  // Maintenance ends: the banner is gone after a reload.
  await setE2eMaintenance(false);
  await page.reload();
  await expect(page.locator('main h1').first()).toBeVisible();
  await expect(banner).toHaveCount(0);
});
