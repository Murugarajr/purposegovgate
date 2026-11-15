import { expect, test } from '@playwright/test';
import { e2eCount, personAs, say, secrets, signIn } from './support';
// Task 19.1, R23.6 and R18.22: the requester asks for a draft. The agent reads the ticket through the governed read, the governance SERVER makes ONE
// hosted call (the deterministic default fake provider: no network, no credential), stores the result, releases it once, and the browser shows the
// stored draft through the Requester's own release route with the AI-draft label. Showing it again never calls the model again.
test('s4-draft: draft a reply, see the labeled preview, show it again without a second model call, and see the hosted state in Requests', async ({ page, browser }) => {
  const dispatchedBefore = await e2eCount(`select count(*) n from execution_attempts where kind = 'HOSTED' and outcome = 'DISPATCHED'`);
  await signIn(page, 'demo-requester');
  await say(page, 'Draft a reply for TCK-1042');
  const preview = page.getByRole('region', { name: 'Draft preview' }).last();
  await expect(preview.getByText('AI-generated draft. Requires human review before sending.')).toBeVisible();
  await expect(preview).toContainText('Damaged item received (synthetic)');
  await expect(preview).toContainText('Output returned in this response');
  const text = await preview.locator('pre').innerText();
  expect(text.length).toBeGreaterThan(20);
  // One reservation, one stored result, one provider call for this draft.
  expect(await e2eCount(`select count(*) n from execution_attempts where kind = 'HOSTED' and outcome = 'DISPATCHED'`)).toBe(dispatchedBefore + 1);
  expect(await e2eCount(`select count(*) n from model_outputs`)).toBeGreaterThanOrEqual(1);
  // "Show again" is another Output Release Request: the same bytes, no new dispatch.
  await preview.getByRole('button', { name: 'Show again' }).click();
  await expect(preview.locator('pre')).toHaveText(text);
  expect(await e2eCount(`select count(*) n from execution_attempts where kind = 'HOSTED' and outcome = 'DISPATCHED'`)).toBe(dispatchedBefore + 1);
  expect(await e2eCount(`select count(*) n from audit_events where action = 'OUTPUT_RELEASE_ATTEMPT'`)).toBeGreaterThanOrEqual(2);
  // The label is for customer-facing previews only: the Requests list is not one, and shows the hosted state instead.
  await page.getByRole('link', { name: 'Requests' }).click();
  const row = page.getByRole('table', { name: 'Action requests' }).getByRole('row').filter({ hasText: 'draft_response_tool' }).first();
  await expect(row).toContainText('released');
  await expect(page.getByText('AI-generated draft. Requires human review before sending.')).toHaveCount(0);
  // The auditor sees the evidence, with no output text in any event.
  const auditor = await personAs(browser, 'demo-auditor');
  await auditor.getByRole('link', { name: 'Requests' }).click();
  await auditor.getByRole('table', { name: 'Action requests' }).getByRole('row').filter({ hasText: 'draft_response_tool' }).first().getByRole('link', { name: 'Timeline' }).click();
  const events = auditor.getByRole('list', { name: 'Audit events' });
  await expect(events).toContainText('The model call was reserved and recorded before anything was sent');
  await expect(events).toContainText('The provider\'s result was stored');
  await expect(events).toContainText('output returned in response');
  expect(await events.innerText()).not.toContain(text);
  expect(await auditor.content()).not.toContain(secrets().integrationKey);
  await auditor.context().close();
  // The agent keeps no memory of the finished draft, and nothing runs twice.
  await page.getByRole('link', { name: 'Demo console' }).click();
  await say(page, 'check my draft');
  await expect(page.getByText('no draft in progress in my memory').last()).toBeVisible();
  expect(await e2eCount(`select count(*) n from execution_attempts where kind = 'HOSTED' and outcome = 'DISPATCHED'`)).toBe(dispatchedBefore + 1);
});
