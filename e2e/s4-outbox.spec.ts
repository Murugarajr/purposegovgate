import { expect, test } from '@playwright/test';
import { e2eCount, personAs, say, signIn } from './support';
// Task 19.2 and R28: "publish draft to customer" needs the Business Owner's approval of the exact text, then ONE synthetic outbox row. Nothing is sent: a
// network-call spy proves the browser made no request to anything but this application, and a database count proves one row.
test('s4-outbox: publish the released draft, approve the exact text, execute once, and see one synthetic undelivered outbox entry', async ({ page, browser }) => {
  const before = await e2eCount('select count(*) n from customer_messages_demo');
  const external: string[] = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') external.push(r.url()); });
  await signIn(page, 'demo-requester');
  await say(page, 'Draft a reply for TCK-1043');
  const preview = page.getByRole('region', { name: 'Draft preview' }).last();
  await expect(preview.getByText('AI-generated draft. Requires human review before sending.')).toBeVisible();
  const text = await preview.locator('pre').innerText();
  await say(page, 'Publish the draft to the customer');
  await expect(page.getByText('needs approval from the Business Owner for exactly this text')).toBeVisible();
  expect(await e2eCount('select count(*) n from customer_messages_demo')).toBe(before); // asking is not doing
  const owner = await personAs(browser, 'demo-business-owner');
  await owner.getByRole('link', { name: 'Approvals' }).click();
  const task = owner.getByRole('listitem', { name: /Approval task for publish_message_tool/ }).first();
  await expect(task).toContainText('DEMO_OUTBOX'); // the approver sees the destination and the exact text, as plain text
  await expect(task).toContainText(text.slice(0, 40));
  await task.getByRole('button', { name: 'Approve' }).click();
  await expect(owner.getByRole('status').filter({ hasText: 'Decision recorded' })).toBeVisible();
  await owner.context().close();
  await say(page, 'check my publication');
  await expect(page.getByText('nothing was sent or delivered to anyone')).toBeVisible();
  expect(await e2eCount('select count(*) n from customer_messages_demo')).toBe(before + 1);
  expect(await e2eCount(`select count(*) n from customer_messages_demo where synthetic and not delivered`)).toBe(before + 1);
  await page.getByRole('link', { name: 'Outbox' }).click();
  const entry = page.getByRole('list', { name: 'Outbox entries' }).getByRole('listitem').first();
  await expect(entry).toContainText('Synthetic demonstration message, not delivered.');
  await expect(entry.locator('pre')).toHaveText(text);
  expect(external).toEqual([]); // no request to any external host from the browser
  expect(await e2eCount('select count(*) n from customer_messages_demo')).toBe(before + 1); // nothing ran twice
});
