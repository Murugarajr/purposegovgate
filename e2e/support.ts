import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';

export interface E2eSecrets {
  integrationKey: string;
  agentInboundKey: string;
  digestKey: string;
  sessionSecret: string;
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
