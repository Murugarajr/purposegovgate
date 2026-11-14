import { expect, test } from '@playwright/test';
import { personAs, say, signIn } from './support';

// Task 10.2: the approval queue. R23 steps 4 and 5: the Requester cannot approve; the Business Owner approves.
test.describe('s2-approval: requester and approver are separate people', () => {
  test('the requester sees their own task without controls, the Business Owner approves it, and others see nothing', async ({ page, browser }) => {
    await signIn(page, 'demo-requester');
    await say(page, 'New refund £7.25 for TCK-1043');
    await expect(page.getByText('needs approval from the Business Owner')).toBeVisible();
    await expect(page.getByText('Waiting for human approval')).toBeVisible();

    // The Requester's own view: the task is visible, the next required action is stated, and there is nothing to click.
    await page.getByRole('link', { name: 'Approvals' }).click();
    await expect(page.getByRole('heading', { name: 'Approval queue' })).toBeVisible();
    const mine = page.getByRole('listitem', { name: /Approval task for refund_request_tool/ }).first();
    await expect(mine).toContainText('Demo Support Requester (synthetic)');
    await expect(mine).toContainText('A different eligible approver is required');
    await expect(mine.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await expect(mine.getByRole('button', { name: 'Reject' })).toHaveCount(0);

    // A role that does not own this approval sees nothing.
    const other = await personAs(browser, 'demo-data-owner');
    await other.getByRole('link', { name: 'Approvals' }).click();
    await expect(other.getByText('No approval tasks waiting for you.')).toBeVisible();
    await other.context().close();

    // The Business Owner sees it grouped by role and risk tier, with redacted parameters and the digest, and approves.
    const owner = await personAs(browser, 'demo-business-owner');
    await owner.getByRole('link', { name: 'Approvals' }).click();
    const group = owner.getByRole('region', { name: 'Business Owner · HIGH risk' });
    await expect(group).toBeVisible();
    const task = group.getByRole('listitem', { name: /Approval task for refund_request_tool/ }).filter({ hasText: 'TCK-1043' }).first();
    await expect(task).toContainText('Demo Support Requester (synthetic)');
    await expect(task).toContainText('SupportRefundAgent v1.0');
    await expect(task.getByRole('table', { name: 'Request parameters' })).toContainText('725');
    await expect(task.getByRole('table', { name: 'Request parameters' })).toContainText('GBP');
    await expect(task).toContainText('Request digest');
    await expect(task).toContainText('HIGH (internal governance classification)'); // R7.8: a tier is never shown bare
    await expect(owner.getByText('Risk tiers are internal governance classifications under configured Policy')).toBeVisible();
    await task.getByRole('button', { name: 'Approve' }).click();
    await expect(owner.getByRole('status').filter({ hasText: 'Decision recorded' })).toBeVisible();
    await expect(group.getByRole('listitem').filter({ hasText: 'TCK-1043' })).toHaveCount(0);
    await owner.context().close();

    // The Requester's request is now approved and waiting for the agent to run it.
    await page.getByRole('link', { name: 'Requests' }).click();
    await expect(page.getByRole('table', { name: 'Action requests' }).getByRole('row').nth(1)).toContainText('Approved, waiting to run');

    // Finish it, so this test leaves no pending refund in the agent for the next one (the agent keeps pending refunds per requester).
    await page.getByRole('link', { name: 'Demo console' }).click();
    await say(page, 'Check my refund for TCK-1043');
    await expect(page.getByText('was approved and recorded once')).toBeVisible();
  });

  test('the Business Owner can reject, and the request is denied', async ({ page, browser }) => {
    await signIn(page, 'demo-requester');
    await say(page, 'New refund £2.10 for TCK-1044');
    await expect(page.getByText('needs approval')).toBeVisible();
    const owner = await personAs(browser, 'demo-business-owner');
    await owner.getByRole('link', { name: 'Approvals' }).click();
    const task = owner.getByRole('listitem', { name: /Approval task for refund_request_tool/ }).filter({ hasText: 'TCK-1044' }).first();
    await task.getByRole('button', { name: 'Reject' }).click();
    await expect(owner.getByRole('status').filter({ hasText: 'Decision recorded' })).toBeVisible();
    await owner.context().close();
    await page.getByRole('link', { name: 'Demo console' }).click();
    await say(page, 'Check my refund for TCK-1044');
    await expect(page.getByText('Denied').last()).toBeVisible();
    await say(page, 'Check my refund for TCK-1044');
    await expect(page.getByText('no record of that refund request').last()).toBeVisible(); // a rejected refund is forgotten: the agent now says it has no record, and sends nothing
  });
});
