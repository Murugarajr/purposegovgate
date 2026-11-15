import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Browser, type Page } from '@playwright/test';
import pg from 'pg';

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

export async function signIn(page: Page, username = 'demo-requester') {
  await page.goto('/');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(secrets().passwords[username]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Demo console' })).toBeVisible();
}

/** Strings that exist only as protected fixture values. */
export const PROTECTED = ['PROHIBITED-MARKER', 'RESTRICTED-MARKER', 'alex.synthetic', 'sam.synthetic', 'robin.synthetic', 'kim.synthetic'];

/** Counts rows in the e2e database only. It refuses any other database name, and reads credentials from the git-ignored .env. */
export async function e2eCount(sqlText: string): Promise<number> {
  const env: Record<string, string> = {};
  for (const line of readFileSync(path.join(process.cwd(), '.env'), 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) env[m[1]!] = m[2]!;
  }
  const db = 'pgg_e2e';
  const url = `postgres://pgg_owner:${encodeURIComponent(env.PGG_OWNER_PASSWORD!)}@127.0.0.1:${env.PGG_DB_PORT ?? '55432'}/${db}`;
  if (!url.endsWith('/pgg_e2e')) throw new Error('e2e helpers only read the e2e database');
  const c = new pg.Client({ connectionString: url });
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
 * It connects as the owner to `pgg_e2e` ONLY and refuses any other database. Always restore NORMAL in a `finally` or `afterEach`.
 */
export async function setE2eMaintenance(on: boolean): Promise<void> {
  const env: Record<string, string> = {};
  for (const line of readFileSync(path.join(process.cwd(), '.env'), 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) env[m[1]!] = m[2]!;
  }
  const url = `postgres://pgg_owner:${encodeURIComponent(env.PGG_OWNER_PASSWORD!)}@127.0.0.1:${env.PGG_DB_PORT ?? '55432'}/pgg_e2e`;
  if (!url.endsWith('/pgg_e2e')) throw new Error('e2e helpers only change the e2e database');
  const c = new pg.Client({ connectionString: url });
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
