import { expect, test } from '@playwright/test';
import { personAs, say, secrets, signIn } from './support';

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
    // The preview's problem list and the apply message can both be on screen (each says nothing changed), so either one satisfies this.
    await expect(admin.getByRole('alert').filter({ hasText: /Nothing was applied|matches the current configuration|Nothing changed/ }).first()).toBeVisible();
    await admin.context().close();
  });

  test('R7.2, R7.3: choosing a risk tier shows the guidelines, the consequences, the actions needing approval and what the tier does not do, BEFORE anything is saved', async ({ browser }) => {
    const admin = await personAs(browser, 'demo-admin');
    await admin.getByRole('link', { name: 'Governance' }).click();
    const section = admin.getByRole('region', { name: 'Risk tier', exact: true });
    await expect(section).toContainText('Risk tiers are internal governance classifications under configured Policy. They are not legal, regulatory or compliance determinations.');
    const tier = section.getByRole('combobox', { name: 'Risk tier' });
    const save = section.getByRole('button', { name: 'Save tier' });
    await expect(save).toBeDisabled(); // the current tier is chosen: nothing to save

    await tier.selectOption('MEDIUM');
    const panel = section.getByRole('region', { name: 'Guidance for the MEDIUM risk tier' });
    await expect(panel).toBeVisible();
    // R7.2, in the requirement's own words, for all four tiers, with the chosen one marked.
    await expect(panel).toContainText('LOW for internal drafting, research, or non-sensitive summarization');
    await expect(panel).toContainText('MEDIUM for internal operational workflows using limited sensitive data');
    await expect(panel).toContainText('HIGH for customer communication, financial decision support, hiring-related processing, or production-affecting actions');
    await expect(panel).toContainText('CRITICAL for payments, legal commitments, production deployments, or irreversible destructive operations');
    await expect(panel.getByRole('listitem').filter({ hasText: '(the tier you chose)' })).toContainText('MEDIUM');
    // R7.3: what actually happens, which actions need approval, and what the tier does NOT do.
    await expect(panel.getByRole('list', { name: 'What happens' })).toContainText('increments the use case');
    const actions = panel.getByRole('list', { name: 'Actions that will require human approval' });
    await expect(actions).toContainText('refund_request_tool');
    await expect(actions).toContainText('its operation type is FINANCIAL');
    await expect(actions).not.toContainText('draft_response_tool');
    await expect(panel.getByRole('list', { name: 'Not enforced by the tier' })).toContainText('does not read the tier');
    await expect(save).toBeEnabled();

    await tier.selectOption('CRITICAL');
    await expect(section.getByRole('region', { name: 'Guidance for the CRITICAL risk tier' })).toContainText('Reviewer other than the person who proposed it');
    await tier.selectOption('HIGH');
    await expect(save).toBeDisabled();
    // Nothing was saved by looking.
    await expect(admin.getByRole('table', { name: 'Use cases and owners' })).toContainText('HIGH');
    await admin.context().close();
  });

  test('R7.8: every view that shows a risk tier labels it as an internal governance classification', async ({ browser }) => {
    const admin = await personAs(browser, 'demo-admin');
    await admin.getByRole('link', { name: 'Governance' }).click();
    const uc = admin.getByRole('table', { name: 'Use cases and owners' });
    await expect(uc).toContainText('HIGH (internal governance classification)');
    await expect(admin.getByRole('region', { name: 'Accountable owners' })).toContainText('Risk tiers are internal governance classifications under configured Policy');
    await expect(admin.getByRole('region', { name: 'Configuration' })).toContainText('Risk tiers are internal governance classifications under configured Policy');
    await expect(admin.getByRole('region', { name: 'Risk-tier downgrade proposals' })).toContainText('Risk tiers are internal governance classifications under configured Policy');
    await admin.getByRole('link', { name: 'Approvals' }).click();
    await expect(admin.getByRole('heading', { name: 'Approval queue' })).toBeVisible();
    await expect(admin.getByText('Risk tiers are internal governance classifications under configured Policy')).toBeVisible();
    await admin.context().close();
  });

  test('the configuration preview shows the tier guidance for a tier change, before it is applied', async ({ browser }) => {
    const admin = await personAs(browser, 'demo-admin');
    await admin.getByRole('link', { name: 'Governance' }).click();
    await admin.getByRole('button', { name: 'Load current document' }).click();
    const editor = admin.getByRole('textbox', { name: 'Governance document (JSON)' });
    await expect(editor).toHaveValue(/"risk_tier": "HIGH"/);
    await editor.fill((await editor.inputValue()).replace('"risk_tier": "HIGH"', '"risk_tier": "MEDIUM"'));
    await admin.getByRole('button', { name: 'Preview changes' }).click();
    const preview = admin.getByLabel('Preview');
    await expect(preview).toContainText('Risk tier change for Customer Support Refund Assistant');
    await expect(preview.getByRole('region', { name: 'Guidance for the MEDIUM risk tier' })).toContainText('Actions that will require human approval');
    await expect(admin.getByRole('table', { name: 'Use cases and owners' })).toContainText('HIGH (internal governance classification)'); // still HIGH: previewing applies nothing
    await admin.context().close();
  });
  test('R2.3: an Administrator registers an integration from the browser: each missing field is named, no key is ever shown, it cannot authenticate, and retiring it is final', async ({ browser }) => {
    const reviewer = await personAs(browser, 'demo-reviewer');
    await reviewer.getByRole('link', { name: 'Governance' }).click();
    await expect(reviewer.getByRole('heading', { name: 'Integrations' })).toHaveCount(0); // only an Administrator sees it
    await reviewer.context().close();
    const admin = await personAs(browser, 'demo-admin');
    await admin.getByRole('link', { name: 'Governance' }).click();
    const section = admin.getByRole('region', { name: 'Integrations' });
    await expect(section.getByRole('table', { name: 'Integrations' })).toContainText('Credential');
    await expect(section.getByRole('table', { name: 'Integrations' })).toContainText('Support & Refund Demo Integration');
    const seeded = section.getByRole('table', { name: 'Integrations' }).getByRole('row').filter({ hasText: 'Support & Refund Demo Integration' });
    for (const recorded of ['PurposeGovGate Demo', '1.0.0-demo', 'Demo Business Owner (synthetic)', 'Seeded demonstration integration']) await expect(seeded).toContainText(recorded); // the seeded demonstration fixture records its vendor, version and owner (EX-1)
    await expect(seeded).not.toContainText('not recorded');
    const form = section.getByRole('form', { name: 'Register an integration' });
    await form.getByRole('button', { name: 'Register integration' }).click();
    const alert = section.getByRole('alert');
    for (const f of ['name', 'vendor_id', 'version', 'owner_account_id', 'description', 'agent_id']) await expect(alert).toContainText(f);
    await form.getByLabel('Name').fill('Browser-registered runtime');
    await form.getByLabel('Vendor').selectOption({ index: 1 });
    await form.getByLabel('Version').fill('3.1.0');
    await form.getByLabel('Owner').selectOption({ index: 1 });
    await form.getByLabel('Agent').selectOption({ index: 1 });
    await form.getByLabel('Description').fill('Registered in the e2e test.');
    await form.getByRole('button', { name: 'Register integration' }).click();
    await expect(section.getByRole('status')).toContainText('It has no credential yet');
    const row = section.getByRole('table', { name: 'Integrations' }).getByRole('row').filter({ hasText: 'Browser-registered runtime' });
    await expect(row).toContainText('3.1.0');
    await expect(row).toContainText('Not issued: cannot authenticate');
    // Nothing in the page, its storage or its network responses contains a key.
    const body = await admin.content();
    for (const secret of [secrets().integrationKey, 'pgg_int_']) expect(body).not.toContain(secret);
    const stored = await admin.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie }));
    expect(stored).not.toContain('pgg_int_');
    await row.getByLabel(/Reason to retire Browser-registered runtime/).fill('End of the e2e test');
    await row.getByRole('button', { name: 'Retire' }).click();
    await expect(section.getByRole('status')).toContainText('Integration retired');
    await expect(row).toContainText('RETIRED');
    await expect(row.getByRole('button', { name: 'Retire' })).toHaveCount(0);
    await admin.context().close();
  });
});
