import { expect, test } from '@playwright/test';
import { personAs } from './support';

// Named to run LAST (it sorts after every s* spec, including the S4 drafting specs): it retires the demo agent, which is final, so no later spec can use it. The browser has no "retire" button; retirement
// is the explicit lifecycle edit in the configuration document, which this test makes through the same API the Configuration editor uses.
test('an agent retired while suspended is not offered for resume, and is shown as final', async ({ browser }) => {
  const admin = await personAs(browser, 'demo-admin');
  await admin.getByRole('link', { name: 'Governance' }).click();
  const row = admin.getByRole('table', { name: 'Agents' }).getByRole('row').filter({ hasText: 'SupportRefundAgent' });
  await row.getByLabel(/Reason for SupportRefundAgent/).fill('Misbehaving');
  await row.getByRole('button', { name: 'Suspend' }).click();
  await expect(admin.getByRole('status').filter({ hasText: 'Agent suspended' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Resume' })).toBeVisible(); // while suspended, resume is offered

  const status = await admin.evaluate(async () => {
    const s = await (await fetch('/api/v1/session', { credentials: 'same-origin' })).json();
    const c = await (await fetch('/api/v1/governance/config', { credentials: 'same-origin' })).json();
    c.document.agents[0].status = 'RETIRED';
    const r = await fetch('/api/v1/governance/config/apply', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': s.csrfToken },
      body: JSON.stringify({ base_config_version: c.config_version, reason: 'Withdrawn from operation', document: c.document }),
    });
    return r.status;
  });
  expect(status).toBe(200);

  await admin.reload();
  await admin.getByRole('link', { name: 'Governance' }).click();
  const retired = admin.getByRole('table', { name: 'Agents' }).getByRole('row').filter({ hasText: 'SupportRefundAgent' });
  await expect(retired).toContainText('RETIRED');
  await expect(retired).toContainText('kept as history and cannot be resumed');
  await expect(retired).toContainText('Retired. This is final.');
  await expect(retired.getByRole('button', { name: 'Resume' })).toHaveCount(0);
  await expect(retired.getByRole('button', { name: 'Suspend' })).toHaveCount(0);
  await admin.context().close();
});
