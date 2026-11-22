import { expect, type Browser, type Page } from '@playwright/test';
import { secrets } from './support';
// Keyboard-only helpers (R21.2, design 9.4). Nothing here uses a mouse: the page is driven with Tab, Shift+Tab, Enter, Space and typing, and every stop is checked for a visible focus ring.
/** The accessible name of the focused element, as a keyboard user would hear it. */
export const focusedLabel = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return '';
    const labelled = (el as HTMLInputElement).labels?.[0]?.textContent;
    return (el.getAttribute('aria-label') || labelled || el.textContent || (el as HTMLInputElement).value || '').replace(/\s+/g, ' ').trim();
  });
/** The focused element must show a visible ring: an outline at least 2px wide that is not "none" (WCAG 2.4.7, 2.4.11). */
export async function expectFocusVisible(page: Page) {
  const ring = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const s = getComputedStyle(el);
    return { style: s.outlineStyle, width: parseFloat(s.outlineWidth), tag: el.tagName, text: (el.textContent ?? '').trim().slice(0, 40) };
  });
  expect(ring, 'something is focused').not.toBeNull();
  expect(ring!.style, `focus ring on ${ring!.tag} "${ring!.text}"`).not.toBe('none');
  expect(ring!.width, `focus ring width on ${ring!.tag} "${ring!.text}"`).toBeGreaterThanOrEqual(2);
}
/** Presses Tab until the focused element's name matches, then checks its focus ring. Fails if it is not reachable within `max` presses. */
export async function tabTo(page: Page, name: RegExp | string, max = 120): Promise<void> {
  const seen: string[] = [];
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    const label = await focusedLabel(page);
    seen.push(label);
    if (typeof name === 'string' ? label === name || label.startsWith(name) : name.test(label)) {
      await expectFocusVisible(page);
      return;
    }
  }
  throw new Error(`could not reach "${String(name)}" with the keyboard in ${max} presses; passed: ${seen.slice(0, 12).join(' | ')} ...`);
}
/** After a route change, focus is on the new page heading (a keyboard user starts reading at the top of the new page). */
export async function expectHeadingFocused(page: Page, text: RegExp | string) {
  await expect.poll(() => page.evaluate(() => (document.activeElement?.tagName === 'H1' ? document.activeElement.textContent?.replace(/\s+/g, ' ').trim() : null)), { timeout: 15_000 }).toMatch(typeof text === 'string' ? new RegExp(text) : text);
}
/** Activate the focused control with the keyboard. */
export const activate = (page: Page, key: 'Enter' | 'Space' = 'Enter') => page.keyboard.press(key);
/** Signs in without touching the mouse: on the public landing page Tab to "Open demo" and press Enter; the sign-in dialog opens with focus in Username (its prefilled text selected), type,
 *  Tab to Password, type, Enter. The Demo console opens. */
export async function kbSignIn(page: Page, username: string) {
  await page.goto('/');
  await expect(page.getByText('Let agents work.')).toBeVisible();
  await tabTo(page, 'Open demo');
  await activate(page);
  await expect(page.getByRole('dialog', { name: 'Sign in to try the demo' })).toBeVisible();
  expect(await focusedLabel(page)).toBe('Username');
  await page.keyboard.type(username);
  await page.keyboard.press('Tab');
  expect(await focusedLabel(page)).toBe('Password');
  await page.keyboard.type(secrets().passwords[username]!);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Demo console', level: 1 })).toBeVisible();
}
export async function kbPerson(browser: Browser, username: string): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: 'http://localhost:4010' });
  const page = await ctx.newPage();
  await kbSignIn(page, username);
  return page;
}
/** Types a chat message and sends it with Enter, from the keyboard alone. */
export async function kbSay(page: Page, message: string) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await tabTo(page, 'Message');
  await page.keyboard.type(message);
  await page.keyboard.press('Enter');
}
/** Goes to a main-navigation link by keyboard. */
export async function kbNavigate(page: Page, link: string, heading: RegExp) {
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); });
  // Start from the top of the page: Tab from the document start passes the skip link, then the navigation.
  await page.evaluate(() => (document.querySelector('a.skip-link') as HTMLElement | null)?.focus());
  expect(await focusedLabel(page), 'the skip link must hold focus before the Tab sequence starts').toBe('Skip to main content');
  await tabTo(page, link, 30);
  await activate(page);
  await expectHeadingFocused(page, heading);
}
