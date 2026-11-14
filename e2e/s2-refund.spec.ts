import { expect, test } from '@playwright/test';
import { e2eCount, personAs, say, signIn } from './support';

// Task 12.1 and R23 steps 4 to 7: the whole refund, end to end, with separated accounts.
test('s2-refund: ask, approve by a different person, execute once, receipt, then audit and export', async ({ page, browser }) => {
  const before = await e2eCount('select count(*) n from refund_requests_demo');

  await signIn(page, 'demo-requester');
  await say(page, 'New refund £12.50 for TCK-1042');
  await expect(page.getByText('needs approval from the Business Owner')).toBeVisible();
  expect(await e2eCount('select count(*) n from refund_requests_demo')).toBe(before); // asking is not doing

  await say(page, 'Check my refund for TCK-1042');
  await expect(page.getByText('still waiting for the Business Owner')).toBeVisible();
  expect(await e2eCount('select count(*) n from refund_requests_demo')).toBe(before);

  const owner = await personAs(browser, 'demo-business-owner');
  await owner.getByRole('link', { name: 'Approvals' }).click();
  const task = owner.getByRole('listitem', { name: /Approval task for refund_request_tool/ }).filter({ hasText: 'TCK-1042' }).first();
  await task.getByRole('button', { name: 'Approve' }).click();
  await expect(owner.getByRole('status').filter({ hasText: 'Decision recorded' })).toBeVisible();
  await owner.context().close();
  expect(await e2eCount('select count(*) n from refund_requests_demo')).toBe(before); // approving is not executing

  // The requester asks again (a new chat turn, a new session reference): the agent sees AUTHORIZED, executes once, and shows the receipt.
  await say(page, 'Check my refund for TCK-1042');
  await expect(page.getByText('was approved and recorded once')).toBeVisible();
  const receipt = page.getByRole('term').filter({ hasText: /^operation_type$/ });
  await expect(receipt).toBeVisible();
  const receiptBox = page.getByLabel('Operation receipt').last();
  await expect(receiptBox).toContainText('REFUND_REQUEST');
  await expect(receiptBox).toContainText('TCK-1042');
  await expect(receiptBox).toContainText('COMPLETED');
  await expect(receiptBox).not.toContainText('1250'); // a receipt never carries the amount
  await expect(receiptBox).not.toContainText('GBP');
  expect(await e2eCount('select count(*) n from refund_requests_demo')).toBe(before + 1);
  expect(await e2eCount(`select count(*) n from refund_requests_demo where amount_minor = 1250 and currency = 'GBP' and target_id = 'TCK-1042'`)).toBeGreaterThanOrEqual(1);

  // Nothing is left to check, and nothing runs twice.
  await say(page, 'Check my refund for TCK-1042');
  await expect(page.getByText('no record of that refund request').last()).toBeVisible();
  expect(await e2eCount('select count(*) n from refund_requests_demo')).toBe(before + 1);

  // Audit: the Auditor opens the timeline with the full ordered evidence and exports the bundle (R23 step 7).
  const auditor = await personAs(browser, 'demo-auditor');
  await auditor.getByRole('link', { name: 'Requests' }).click();
  const row = auditor.getByRole('table', { name: 'Action requests' }).getByRole('row').filter({ hasText: 'refund_request_tool' }).filter({ hasText: 'Allowed and completed' }).first();
  await row.getByRole('link', { name: 'Timeline' }).click();
  const events = auditor.getByRole('list', { name: 'Audit events' }).getByRole('listitem');
  await expect(events.filter({ hasText: 'An approval task was created' })).toHaveCount(1);
  await expect(events.filter({ hasText: 'decided the approval task' })).toHaveCount(1);
  await expect(events.filter({ hasText: 'approved tool ran against the local synthetic fixture' })).toHaveCount(1);
  await expect(events.filter({ hasText: 'committed together' })).toHaveCount(1);
  const [download] = await Promise.all([auditor.waitForEvent('download'), auditor.getByRole('button', { name: 'Export evidence bundle' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^evidence-bundle-.*\.json$/);
  const bundle = JSON.parse(await (await import('node:fs/promises')).readFile((await download.path())!, 'utf8'));
  expect(bundle).toMatchObject({ schema_version: 'evidence-bundle/1', outcome: { state: 'COMPLETED' } });
  expect(bundle.label).toMatch(/not a legal or compliance certification/);
  expect(bundle.digest.request_digest).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(bundle)).not.toMatch(/pgg_rsr_|itk_|argon2/);
  await expect(auditor.getByRole('status').filter({ hasText: 'Exported (evidence-bundle/1)' })).toBeVisible();
  await auditor.context().close();

  // The requester can see their own timeline but is offered no export.
  await page.getByRole('link', { name: 'Requests' }).click();
  await page.getByRole('table', { name: 'Action requests' }).getByRole('row').filter({ hasText: 'refund_request_tool' }).first().getByRole('link', { name: 'Timeline' }).click();
  await expect(page.getByRole('heading', { name: 'Audit timeline' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export evidence bundle' })).toHaveCount(0);
});

test('s2-refund: two refunds in flight stay separate, and "check my refund" asks which one', async ({ page }) => {
  await signIn(page, 'demo-requester');
  await say(page, 'New refund £3.00 for TCK-1043');
  await expect(page.getByText('needs approval').last()).toBeVisible();
  await say(page, 'New refund £4.00 for TCK-1044');
  await expect(page.getByText('needs approval').last()).toBeVisible();
  await say(page, 'Check my refund');
  const ask = page.getByText(/Which one do you mean\?/).last();
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('£3.00 for TCK-1043');
  await expect(ask).toContainText('£4.00 for TCK-1044');
  await expect(ask).toContainText('I have not changed anything');
});
test('s2-refund: a plain refund command asks whether it is new, and creates no request until "New refund ..." is said', async ({ page }) => {
  await signIn(page, 'demo-requester');
  const before = await e2eCount("select count(*) as n from action_requests where material_params::text like '%TCK-1077%'");
  await say(page, 'Refund £5.55 for TCK-1077');
  await expect(page.getByText(/genuinely new refund/).last()).toBeVisible();
  await expect(page.getByText(/view-only/).last()).toBeVisible();
  expect(await e2eCount("select count(*) as n from action_requests where material_params::text like '%TCK-1077%'")).toBe(before);
  await say(page, 'New refund £5.55 for TCK-1077');
  await expect(page.getByText('needs approval').last()).toBeVisible();
  expect(await e2eCount("select count(*) as n from action_requests where material_params::text like '%TCK-1077%'")).toBe(before + 1);
});
