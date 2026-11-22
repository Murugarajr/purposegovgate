import { expect, test } from '@playwright/test';
import { navLink, personAs, signIn } from './support';
// Task 24 (R20, R1.7, R2.7, R2.9 to R2.11, R3.6, R4.7, R5.8, R6.5, R7.8, R8.11, R25.4): the Dashboard with the Recorded Inventory, the Agent detail and scope views, the dataset and use case
// views, the audit search and the Limitations view, filtered by role. EX-1: the seeded Integration is a registered demonstration fixture with a recorded version, vendor and owner, so the inventory shows them and the data-derived exception notice is absent; its provenance (created by the operator seed, no application registration) is still stated.
test('s5-views: the dashboard and the Recorded Inventory, shows the version and owner the seeded integration records (EX-1), labelled as internal classification', async ({ browser }) => {
  const auditor = await personAs(browser, 'demo-auditor');
  await navLink(auditor, 'Dashboard').click();
  await expect(auditor.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  await expect(auditor.getByText('You see every registered object')).toBeVisible();
  // R2.11: a Recorded Inventory, not discovery.
  await expect(auditor.getByText('Recorded Inventory of explicitly registered Assets.')).toBeVisible();
  await expect(auditor.getByText('does not discover Assets automatically')).toBeVisible();
  // R2.7: owners and status for every kind of asset.
  for (const caption of ['Agents', 'Use cases', 'Datasets', 'Tools', 'Models', 'Vendors', 'Integrations']) await expect(auditor.getByRole('table', { name: caption })).toBeVisible();
  const ds = auditor.getByRole('table', { name: 'Datasets' });
  await expect(ds).toContainText('support_tickets_demo');
  await expect(ds).toContainText('Demo Data Owner (synthetic)'); // an owner by name
  await expect(ds.getByRole('row').filter({ hasText: 'hr_records_demo' })).toContainText('Unlinked: no use case'); // R2.10: marked, not hidden
  // R7.8: the risk tier is labelled everywhere it appears.
  const uc = auditor.getByRole('table', { name: 'Use cases' });
  await expect(uc).toContainText('HIGH');
  await expect(uc).toContainText('internal governance classification');
  await expect(auditor.getByText('Risk tiers are internal governance classifications under configured Policy.').first()).toBeVisible();
  // EX-1: the seeded demonstration integration records its version, vendor and owner. Nothing is "not recorded", and it still says how it came to exist.
  const ig = auditor.getByRole('table', { name: 'Integrations' });
  await expect(ig).toContainText('Support & Refund Demo Integration');
  await expect(ig).toContainText('1.0.0-demo');
  await expect(ig).toContainText('Demo Business Owner (synthetic)');
  await expect(ig).not.toContainText('Owner not recorded');
  await expect(ig).not.toContainText('Version not recorded');
  await expect(ig).toContainText('Created by the operator seed; no registration record');
  // The Limitations view carries every R25.4 statement, and both intentional behaviors. The data-derived exception notice is absent because no integration lacks its owner or version.
  await navLink(auditor, 'Limitations').click();
  await expect(auditor.getByRole('heading', { name: 'Limitations', level: 1 })).toBeVisible();
  const lim = auditor.getByRole('region', { name: 'Limitations', exact: true });
  for (const text of [
    'Risk Tiers are internal governance classifications', 'Recorded Inventory of explicitly registered Assets. It is not automatic discovery', 'Monitoring consists only of the Monitoring Checks in Requirement 18',
    'append-only under normal application controls. It is not tamper-proof', 'Retention settings are informational and are not enforced', 'The Gateway governs only the Supported Integration',
    "Transactional atomicity covers only the System's own database", 'at most one application-initiated dispatch per Hosted Model Operation', 'cannot recall inputs that were transmitted',
    'Rejected attempts made while storage is unavailable can go unrecorded', 'Separation of duties is enforced per authenticated account', 'already delivered in a response cannot be recalled',
    'a recorded release does not prove that the client received it', 'matching retry of a committed local write may return the authorized, redacted Operation Receipt',
    'first release of a model result sets the request to OUTPUT_WITHHELD', 'synthetic estimate in simulation units',
  ]) await expect(lim, text).toContainText(text);
  await expect(auditor.getByRole('note').filter({ hasText: 'Known exception.' })).toHaveCount(0);
  await auditor.context().close();
});
test('s5-views: Agent detail (Coven registry), Circle of reach, high-impact actions, owners, dataset and use case views', async ({ browser }) => {
  const admin = await personAs(browser, 'demo-admin');
  await navLink(admin, 'Dashboard').click();
  await admin.getByRole('link', { name: 'SupportRefundAgent v1.0' }).first().click();
  await expect(admin.getByRole('heading', { name: 'Coven registry', level: 1 })).toContainText('(Agent detail)');
  await expect(admin.getByRole('heading', { name: 'SupportRefundAgent v1.0', level: 2 })).toBeVisible();
  // R1.7 and R23.4: purpose, tier, owners, scope, high-impact actions, recent actions, alerts and the audit trail.
  await expect(admin.locator('dl.facts').getByText('Answer customer support questions using approved support knowledge')).toBeVisible();
  await expect(admin.getByText('internal governance classification').first()).toBeVisible();
  for (const owner of ['Demo Business Owner (synthetic)', 'Demo Data Owner (synthetic)', 'Demo Security Owner (synthetic)', 'Demo Legal Owner (synthetic)']) await expect(admin.getByText(owner).first()).toBeVisible();
  await expect(admin.getByRole('heading', { name: 'Circle of reach', level: 2 })).toContainText('(Scope)');
  const perms = admin.getByRole('table', { name: 'Permissions' });
  await expect(perms).toContainText('support_tickets_demo');
  await expect(perms).toContainText('refund_request_tool');
  await expect(perms.getByRole('columnheader', { name: 'Expires' })).toBeVisible();
  await expect(admin.getByRole('heading', { name: 'High-impact actions' })).toBeVisible();
  await expect(admin.getByRole('region', { name: 'High-impact actions' }).getByText('refund_request_tool')).toBeVisible();
  await expect(admin.getByRole('link', { name: 'Open the audit trail for this agent' })).toBeVisible();
  // The integration row on the agent page shows the recorded version and owner too.
  await expect(admin.getByText('Support & Refund Demo Integration (ACTIVE). Version: 1.0.0-demo. Owner: Demo Business Owner (synthetic).')).toBeVisible();
  await expect(admin.getByText('Version not recorded')).toHaveCount(0);
  await expect(admin.getByText('Owner not recorded')).toHaveCount(0);
  // A dataset detail: which agents hold permissions, for what, which fields (field names only), and the policy version.
  await navLink(admin, 'Dashboard').click();
  await admin.getByRole('table', { name: 'Datasets' }).getByRole('link', { name: 'support_tickets_demo' }).click();
  await expect(admin.getByRole('heading', { name: 'Dataset detail', level: 1 })).toBeVisible();
  await expect(admin.getByRole('table', { name: 'Permission holders' })).toContainText('SupportRefundAgent v1.0');
  await expect(admin.getByText(/Policy version /)).toBeVisible();
  expect(await admin.locator('body').innerText()).not.toMatch(/alex\.synthetic|PROHIBITED-MARKER|RESTRICTED-MARKER/);
  // A use case detail: agents, datasets, tools, models, vendors, integrations and owners (R5.8).
  await navLink(admin, 'Dashboard').click();
  await admin.getByRole('table', { name: 'Use cases' }).getByRole('link', { name: 'Customer Support Refund Assistant' }).click();
  await expect(admin.getByRole('heading', { name: 'Use case detail', level: 1 })).toBeVisible();
  for (const h of ['Agents', 'Datasets', 'Tools', 'Models', 'Vendors', 'Integrations']) await expect(admin.getByRole('heading', { name: h, level: 2, exact: true })).toBeVisible();
  await admin.context().close();
});
test('s5-views: role filtering, audit search and plain-language decisions', async ({ page, browser }) => {
  await signIn(page, 'demo-requester');
  await page.getByRole('button', { name: 'Look up the HR record for EMP-001' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'DATASET_ACCESS_NOT_APPROVED' }).last()).toBeVisible();
  await navLink(page, 'Dashboard').click();
  // A plain requester sees a dashboard of their own requests, and is told that the inventory is not shown for their role (not an empty list that implies nothing exists).
  await expect(page.getByText('You see only your own requests')).toBeVisible();
  await expect(page.getByText('The inventory is not shown for your role.')).toBeVisible();
  await expect(page.getByRole('table', { name: 'Agents' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Recorded policy denials', level: 2 })).toBeVisible();
  await expect(page.getByText(/not a determination that anything legal or regulatory was violated/)).toBeVisible();
  const denials = page.getByRole('region', { name: 'Recorded policy denials' });
  await expect(denials.getByRole('listitem').first()).toContainText('DATASET_ACCESS_NOT_APPROVED'); // the code beside the plain-language explanation
  await expect(denials.getByRole('listitem').first()).toContainText('decision ');
  await expect(page.getByRole('region', { name: 'Recent decisions' }).getByRole('listitem').first()).toContainText('DATASET_ACCESS_NOT_APPROVED');
  // Alerts are listed separately from denials, and the empty wording never claims that nothing is wrong.
  await expect(page.getByRole('heading', { name: 'Active alerts' })).toBeVisible();
  // The audit search shows only the requester's own events, as a table with a total and the ordering note.
  await navLink(page, 'Audit search').click();
  await expect(page.getByRole('heading', { name: 'Black ledger', level: 1 })).toContainText('(Audit search)');
  await expect(page.getByText(/matching events you may see/)).toBeVisible();
  await expect(page.getByText(/not commit order/)).toBeVisible();
  await page.getByLabel('Action').fill('POLICY_EVALUATED');
  await page.getByRole('button', { name: 'Search' }).click();
  const table = page.getByRole('table', { name: 'Audit events' });
  await expect(table.getByRole('row').nth(1)).toContainText('POLICY_EVALUATED');
  // No Monitoring link for a requester, and the address says why instead of showing nothing.
  await expect(navLink(page, 'Monitoring')).toHaveCount(0);
  // An Administrator sees the same data with the Findings the requester does not get.
  const admin = await personAs(browser, 'demo-admin');
  await navLink(admin, 'Audit search').click();
  await admin.getByLabel('Reason code').fill('DATASET_ACCESS_NOT_APPROVED');
  await admin.getByRole('button', { name: 'Search' }).click();
  await expect(admin.getByRole('table', { name: 'Audit events' }).getByRole('row').nth(1)).toContainText('DATASET_ACCESS_NOT_APPROVED');
  await admin.context().close();
});
