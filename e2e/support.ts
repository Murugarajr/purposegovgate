import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Browser, type Page } from '@playwright/test';
import pg from 'pg';
import { e2eOwnerUrl, parseEnvFile } from './e2e-db';

export interface E2eSecrets {
  integrationKey: string;
  agentInboundKey: string;
  digestKey: string;
  sessionSecret: string;
  handleSecret: string;
  passwords: Record<string, string>;
}

/** Written by scripts/e2e-servers.ts for this run only. Never printed. */
export const secrets = (): E2eSecrets => JSON.parse(readFileSync(path.join(process.cwd(), '.local', 'e2e-env.json'), 'utf8'));

/** A visitor with no session opens the standalone sign-in page (the fallback route #/signin) from the "Sign in" link in the public top bar. */
export async function openSignIn(page: Page) {
  await page.goto('/');
  await expect(page.getByText('Let agents work.')).toBeVisible();
  await expect(page.getByLabel('Username')).toHaveCount(0);
  await page.getByRole('banner').getByRole('link', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible();
}

/** Fills and submits the sign-in form that is on the screen (the standalone page or the dialog: only one is ever present). */
export async function submitSignIn(page: Page, username = 'demo-requester') {
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(secrets().passwords[username]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** The sign-in dialog that a demo entry point opens for a signed-out visitor. */
export const signInDialog = (page: Page) => page.getByRole('dialog', { name: 'Sign in to try the demo' });

/** Signs in the way a visitor does: from the public landing page, "Open demo" opens the sign-in dialog, and signing in there opens the Demo console, where most journeys start. */
export async function signIn(page: Page, username = 'demo-requester') {
  await page.goto('/');
  await expect(page.getByText('Let agents work.')).toBeVisible();
  await page.getByRole('banner').getByRole('link', { name: 'Open demo' }).click();
  await expect(signInDialog(page)).toBeVisible();
  await submitSignIn(page, username);
  await expect(page.getByRole('heading', { name: 'Demo console', level: 1 })).toBeVisible();
  await expect(signInDialog(page)).toHaveCount(0);
}

/** Strings that exist only as protected fixture values. */
export const PROTECTED = ['PROHIBITED-MARKER', 'RESTRICTED-MARKER', 'alex.synthetic', 'sam.synthetic', 'robin.synthetic', 'kim.synthetic'];

/** The one connection URL the e2e helpers use: 127.0.0.1, database pgg_e2e. The port and the owner password come from the process environment first (CI), then the git-ignored .env (see e2e-db.ts). */
const ownerUrl = (): string => e2eOwnerUrl(parseEnvFile(readFileSync(path.join(process.cwd(), '.env'), 'utf8')), process.env);

/** Counts rows in the e2e database only (the database name is fixed in ownerUrl). */
export async function e2eCount(sqlText: string): Promise<number> {
  const c = new pg.Client({ connectionString: ownerUrl() });
  await c.connect();
  try {
    await c.query('SET search_path TO pgg');
    return Number((await c.query(sqlText)).rows[0].n);
  } finally {
    await c.end();
  }
}

/** A second signed-in person in their own browser context, as a separate human would be. */
export async function personAs(browser: Browser, username: string): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: 'http://localhost:4010' });
  const page = await ctx.newPage();
  await signIn(page, username);
  return page;
}

export async function say(page: Page, message: string) {
  await page.getByRole('textbox', { name: 'Message' }).fill(message);
  await page.getByRole('button', { name: 'Send' }).click();
}

/** A link of the main navigation (the dashboard also repeats some of them in its body, so a page-wide name match would be ambiguous). */
export const navLink = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true });
/**
 * Puts the e2e environment into MAINTENANCE (or back to NORMAL), the way `reset start` and `maintenance exit` set the state, under the exclusive governance lock (the guard trigger requires it).
 * It connects as the owner to `pgg_e2e` ONLY (fixed in ownerUrl). Always restore NORMAL in a `finally` or `afterEach`.
 */
export async function setE2eMaintenance(on: boolean): Promise<void> {
  const c = new pg.Client({ connectionString: ownerUrl() });
  await c.connect();
  try {
    await c.query('SET search_path TO pgg');
    await c.query('BEGIN');
    await c.query('select pg_advisory_xact_lock(5201)');
    await c.query('update system_state set mode = $1, reset_phase = $2, entered_by = $3', [on ? 'MAINTENANCE' : 'NORMAL', on ? 'STARTED' : null, on ? 'operator-e2e' : null]);
    await c.query('COMMIT');
  } finally {
    await c.end();
  }
}
