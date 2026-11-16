import { expect, test } from '@playwright/test';
import { e2eCount, navLink, personAs, signIn } from './support';
// Task 22.2 (R18, R27.8, D4, D5): the Watchtower. Real denials from the browser raise real Alerts through the running monitor; each check shows its inputs, threshold, window and limitation; an Alert
// shows its owner, the configuration it applied and its recommendation; only the right people get the controls; the Administrator changes a threshold as a new version. The monitor loop runs in this
// stack every 5 seconds, so the page is reloaded until the Alerts appear (bounded).
test('s5-monitoring: denials raise Alerts, each Alert is explained and owned, controls follow roles, and the Administrator edits a threshold as a new version', async ({ page, browser }) => {
  await signIn(page, 'demo-requester');
  for (let i = 0; i < 3; i += 1) {
    await page.getByRole('button', { name: 'Look up the HR record for EMP-001' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: 'DATASET_ACCESS_NOT_APPROVED' }).nth(i)).toBeVisible();
  }
  // A plain requester has no Monitoring page, and says so rather than showing an empty one.
  await page.goto('/#/monitoring');
  await expect(page.getByRole('alert')).toContainText('Monitoring is available to Administrators');
  const reviewer = await personAs(browser, 'demo-reviewer');
  await navLink(reviewer, 'Monitoring').click();
  await expect(reviewer.getByRole('heading', { name: 'Watchtower', level: 1 })).toBeVisible();
  await expect(reviewer.getByRole('heading', { name: 'Watchtower', level: 1 })).toContainText('(Monitoring)'); // the themed label always carries the plain term
  // R18.16 and R18.17: what each check looks at, with its limitation, and no claim of detecting everything.
  await expect(reviewer.getByText('detects only the configured pattern')).toBeVisible();
  const checks = reviewer.getByRole('table', { name: 'Monitoring checks' });
  for (const id of ['MON-REPEATED-DENIAL', 'MON-UNAPPROVED-TOOL', 'MON-OUT-OF-SCOPE-DATA', 'MON-DATA-VOLUME', 'MON-TOOL-USAGE', 'MON-COST', 'MON-OUTPUT-CHECK', 'MON-OUTPUT-DRIFT']) await expect(checks).toContainText(id);
  await expect(checks).toContainText('demonstration default');
  await expect(checks.getByRole('row').filter({ hasText: 'MON-COST' })).toContainText('synthetic estimate');
  await expect(reviewer.getByText('heuristic review signal').first()).toBeVisible();
  await expect(reviewer.getByText(/also flags quoted or negated uses of a phrase/).first()).toBeVisible();
  await expect(reviewer.locator('body')).not.toContainText(/detects all hallucinations|prevents all|guarantee/i);
  // The Alerts appear after the next scan.
  const repeated = reviewer.getByRole('article', { name: /MON-REPEATED-DENIAL/ });
  await expect.poll(async () => { await reviewer.reload(); return repeated.count(); }, { timeout: 60_000, intervals: [3000] }).toBeGreaterThan(0);
  await expect(repeated.first()).toContainText('WARNING');
  // The observed value is what the monitor RECORDED, and it is at least the configured threshold (an Alert cannot exist below it). It is not "exactly 3": earlier specs of a full run have already caused
  // denials for the same agent inside the 10-minute window, so the monitor can correctly see more than the three this spec adds.
  const alertId = /^alert-([0-9a-f-]{36})$/.exec((await repeated.first().getAttribute('aria-labelledby')) ?? '')?.[1];
  expect(alertId, 'the card names its Alert').toBeTruthy();
  const shown = Number(/Observed\s*(\d+(?:\.\d+)?)/.exec((await repeated.first().textContent()) ?? '')?.[1]);
  const recorded = await e2eCount(`select observed_value as n from alerts where id = '${alertId}'`);
  expect(shown, 'the card shows the recorded observed value').toBe(recorded);
  expect(shown, 'at or above the threshold of 3 denials').toBeGreaterThanOrEqual(3);
  await expect(repeated.first()).toContainText('configuration version 1');
  await expect(repeated.first()).toContainText('Security Owner'); // the default owner role, resolved from the use case
  await expect(repeated.first()).toContainText('Demo Security Owner (synthetic)');
  const outOfScope = reviewer.getByRole('article', { name: /MON-OUT-OF-SCOPE-DATA/ }).first();
  await expect(outOfScope).toContainText('HIGH');
  await expect(outOfScope).toContainText('Nothing was suspended automatically');
  // A Reviewer can set the status; the change is a new audit event.
  const auditsBefore = await e2eCount(`select count(*) n from audit_events where action = 'ALERT_STATUS_CHANGED'`);
  await repeated.first().getByLabel('Set status').selectOption('ACKNOWLEDGED');
  await repeated.first().getByRole('button', { name: 'Save status' }).click();
  await expect(repeated.first().getByRole('status').filter({ hasText: 'The status was recorded.' })).toBeVisible();
  await expect(repeated.first()).toContainText('Acknowledged');
  expect(await e2eCount(`select count(*) n from audit_events where action = 'ALERT_STATUS_CHANGED'`)).toBe(auditsBefore + 1);
  // The Reviewer sees NO control to suspend (visible is not authority). The Security Owner and an Administrator are offered the suspension, a Business Owner the request.
  await expect(reviewer.getByRole('button', { name: /^Suspend / })).toHaveCount(0);
  await expect(reviewer.getByRole('button', { name: 'Submit a Suspension Request' })).toHaveCount(0);
  const security = await personAs(browser, 'demo-security-owner');
  await navLink(security, 'Monitoring').click();
  await expect(security.getByRole('button', { name: 'Suspend SupportRefundAgent v1.0' }).first()).toBeVisible();
  await expect(security.getByText('Only a Reviewer or an Administrator can change its status.').first()).toBeVisible();
  const business = await personAs(browser, 'demo-business-owner');
  await navLink(business, 'Monitoring').click();
  await expect(business.getByRole('button', { name: 'Submit a Suspension Request' }).first()).toBeVisible();
  await expect(business.getByRole('button', { name: /^Suspend / })).toHaveCount(0);
  expect(await e2eCount(`select count(*) n from agents where status <> 'ACTIVE'`)).toBe(0); // no Alert suspended anything
  await security.context().close();
  await business.context().close();
  // The Administrator changes a threshold: a new version, an audit event, and the label stops saying "demonstration default".
  const admin = await personAs(browser, 'demo-admin');
  await navLink(admin, 'Monitoring').click();
  await expect(admin.getByRole('heading', { name: 'Monitoring configuration' })).toBeVisible();
  const decisionsBefore = await e2eCount('select count(*) n from decisions');
  const cfgForm = admin.getByRole('form', { name: 'Monitoring configuration' });
  await cfgForm.getByLabel('Repeated denials: denials needed').fill('4');
  await cfgForm.getByLabel('Reason').fill('e2e: require four denials');
  await cfgForm.getByRole('button', { name: 'Save configuration' }).click();
  await expect(admin.getByRole('status').filter({ hasText: 'Saved as a new version' })).toBeVisible();
  expect(await e2eCount('select max(version) n from monitoring_config_versions')).toBe(2);
  await expect(admin.getByText('Configuration version 2')).toBeVisible();
  await expect(admin.getByRole('table', { name: 'Monitoring checks' }).getByRole('row').filter({ hasText: 'MON-REPEATED-DENIAL' })).toContainText('4 or more denials');
  expect(await e2eCount('select count(*) n from decisions')).toBe(decisionsBefore); // no decision changed or was added by the edit
  // The Alert recorded earlier still says it applied version 1.
  await expect(admin.getByRole('article', { name: /MON-REPEATED-DENIAL/ }).first()).toContainText('configuration version 1');
  // Put the default back so later specs see the demonstration value.
  await cfgForm.getByLabel('Repeated denials: denials needed').fill('3');
  await cfgForm.getByLabel('Reason').fill('e2e: restore the default');
  await cfgForm.getByRole('button', { name: 'Save configuration' }).click();
  await expect(admin.getByText('Configuration version 3')).toBeVisible();
  await cfgForm.getByLabel('Reason').fill('nothing');
  await cfgForm.getByRole('button', { name: 'Save configuration' }).click();
  await expect(admin.getByRole('alert').filter({ hasText: 'Nothing changed' })).toBeVisible(); // an unchanged form is refused before it is sent
  await admin.context().close();
  await reviewer.context().close();
});
