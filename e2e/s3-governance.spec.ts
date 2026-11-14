import { expect, test } from '@playwright/test';
import { personAs, say, signIn } from './support';

// Task 15: the Governance actions view. A refund waits for approval; an Administrator suspends the agent from the browser; the request
// becomes DENIED with AGENT_NOT_ACTIVE; resuming does not revive it. Each role sees only the sections it can use.
test.describe('s3-governance', () => {
  test('suspend the agent while a refund awaits approval: DENIED AGENT_NOT_ACTIVE, and resuming does not revive it', async ({ page, browser }) => {
    await signIn(page, 'demo-requester');
    await expect(page.getByRole('link', { name: 'Governance' })).toHaveCount(0); // a plain requester has no such view
    await say(page, 'New refund £6.00 for TCK-1046');
    await expect(page.getByText('needs approval from the Business Owner')).toBeVisible();

    const admin = await personAs(browser, 'demo-admin');
    await admin.getByRole('link', { name: 'Governance' }).click();
    await expect(admin.getByRole('heading', { name: 'Governance actions' })).toBeVisible();
    const agents = admin.getByRole('table', { name: 'Agents' });
    const row = agents.getByRole('row').filter({ hasText: 'SupportRefundAgent' });
    await row.getByLabel(/Reason for SupportRefundAgent/).fill('Unusual refund volume');
    await row.getByRole('button', { name: 'Suspend' }).click();
    await expect(admin.getByRole('status').filter({ hasText: 'Agent suspended' })).toBeVisible();
    await expect(row).toContainText('SUSPENDED');

    // The requester's request is DENIED with the reason code, immediately.
    await page.getByRole('link', { name: 'Requests' }).click();
    const first = page.getByRole('table', { name: 'Action requests' }).getByRole('row').nth(1);
    await expect(first).toContainText('AGENT_NOT_ACTIVE');

    await row.getByLabel(/Reason for SupportRefundAgent/).fill('Reviewed and cleared');
    await row.getByRole('button', { name: 'Resume' }).click();
    await expect(admin.getByRole('status').filter({ hasText: 'Agent resumed' })).toBeVisible();
    await expect(row).toContainText('ACTIVE');
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.getByRole('table', { name: 'Action requests' }).getByRole('row').nth(1)).toContainText('AGENT_NOT_ACTIVE'); // resume restored nothing

    // Let the agent forget the finished request, so this test leaves nothing pending for anything else.
    await page.getByRole('link', { name: 'Demo console' }).click();
    await say(page, 'Check my refund for TCK-1046');
    await expect(page.getByText(/not active|AGENT_NOT_ACTIVE|denied/i).last()).toBeVisible();
    await admin.context().close();
  });

  test('each role sees only the governance sections it can use; there is no release control for blocked requests', async ({ browser }) => {
    const reviewer = await personAs(browser, 'demo-reviewer');
    await reviewer.getByRole('link', { name: 'Governance' }).click();
    await expect(reviewer.getByRole('heading', { name: 'Risk-tier downgrade proposals' })).toBeVisible();
    await expect(reviewer.getByRole('heading', { name: 'Blocked requests' })).toBeVisible();
    await expect(reviewer.getByRole('heading', { name: 'Suspend and resume' })).toHaveCount(0);
    await expect(reviewer.getByRole('heading', { name: 'Configuration' })).toHaveCount(0);
    await expect(reviewer.getByRole('button', { name: /release/i })).toHaveCount(0);
    await reviewer.context().close();

    const owner = await personAs(browser, 'demo-business-owner');
    await owner.getByRole('link', { name: 'Governance' }).click();
    await expect(owner.getByRole('heading', { name: 'Suspension requests' })).toBeVisible();
    await expect(owner.getByRole('heading', { name: 'Suspend and resume' })).toHaveCount(0);
    await expect(owner.getByRole('heading', { name: 'Configuration' })).toHaveCount(0);
    await expect(owner.getByRole('heading', { name: 'Accountable owners' })).toHaveCount(0);
    await owner.context().close();

    const security = await personAs(browser, 'demo-security-owner');
    await security.getByRole('link', { name: 'Governance' }).click();
    await expect(security.getByRole('heading', { name: 'Suspend and resume' })).toBeVisible();
    await expect(security.getByRole('heading', { name: 'Blocked requests' })).toBeVisible();
    await expect(security.getByRole('heading', { name: 'Configuration' })).toHaveCount(0);
    await security.context().close();

    const admin = await personAs(browser, 'demo-admin');
    await admin.getByRole('link', { name: 'Governance' }).click();
    for (const h of ['Suspend and resume', 'Accountable owners', 'Permissions', 'Configuration', 'Risk-tier downgrade proposals', 'Blocked requests']) {
      await expect(admin.getByRole('heading', { name: h })).toBeVisible();
    }
    await admin.context().close();
  });

  test('the configuration editor loads the current document, previews an unchanged document as "no changes", and refuses to apply it', async ({ browser }) => {
    const admin = await personAs(browser, 'demo-admin');
    await admin.getByRole('link', { name: 'Governance' }).click();
    await admin.getByRole('button', { name: 'Load current document' }).click();
    await expect(admin.getByRole('textbox', { name: 'Governance document (JSON)' })).toHaveValue(/"schema_version": 1/);
    await expect(admin.getByRole('textbox', { name: 'Governance document (JSON)' })).not.toHaveValue(/password|key_hash|csrf/i);
    await admin.getByRole('button', { name: 'Preview changes' }).click();
    await expect(admin.getByRole('table', { name: 'Changes' })).toContainText('No changes.');
    await expect(admin.getByRole('alert').filter({ hasText: 'NO_CHANGE' })).toBeVisible();
    const section = admin.getByRole('region', { name: 'Configuration' });
    await section.getByLabel('Reason').fill('Nothing to change');
    await section.getByRole('button', { name: 'Apply' }).click();
    await expect(admin.getByRole('alert').filter({ hasText: /Nothing was applied|matches the current configuration|Nothing changed/ })).toBeVisible();
    await admin.context().close();
  });
});
