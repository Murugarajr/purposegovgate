import { expect, test, type Response } from '@playwright/test';
import { requesterHandle } from '../apps/server/src/security/handle';
import { secrets, signIn } from './support';

// B-01: nothing the browser can read holds an integration key, a Requester Session Reference, an agent key or a signing secret.
test('B-01 browser credential exposure', async ({ page, context }) => {
  const s = secrets();
  const forbidden = [s.integrationKey, s.agentInboundKey, s.sessionSecret, s.digestKey, s.handleSecret, ...Object.values(s.passwords)];
  const bodies: { url: string; text: string }[] = [];
  const requestHeaders: string[] = [];
  page.on('request', (r) => requestHeaders.push(JSON.stringify(r.headers())));
  page.on('response', async (r: Response) => {
    try {
      bodies.push({ url: r.url(), text: await r.text() });
    } catch {
      /* redirects and cancelled requests have no body */
    }
  });

  await signIn(page);
  await page.getByRole('button', { name: 'Answer ticket TCK-1042' }).click();
  await expect(page.getByText('Allowed and completed')).toBeVisible();
  await page.getByRole('button', { name: 'Look up the HR record for EMP-001' }).click();
  await expect(page.getByText('DATASET_ACCESS_NOT_APPROVED')).toBeVisible();
  await page.getByRole('link', { name: 'Requests' }).click();
  await expect(page.getByRole('table', { name: 'Action requests' })).toBeVisible();

  // The requester handle is correlation metadata on the server-to-agent hop. Compute the value this account's handle really has, and
  // require that it appears nowhere the browser can see.
  const generation = await page.evaluate(async () => (await (await fetch('/api/v1/session')).json()).environmentGeneration as string);
  const handle = requesterHandle(s.handleSecret, { generation, integrationId: '00000000-0000-4000-8000-0000000000e1', accountId: '00000000-0000-4000-8000-0000000000a2' });
  forbidden.push(handle);
  expect(handle).toMatch(/^[0-9a-f]{64}$/);

  // 1. Session cookie flags (production shape: __Host- prefix, Secure, HttpOnly, SameSite=Strict, Path=/).
  const cookies = await context.cookies();
  const session = cookies.find((c) => c.name === '__Host-pgg_session');
  expect(session, 'session cookie present').toBeDefined();
  expect(session).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict', path: '/' });
  expect(cookies).toHaveLength(1);

  // 2. Nothing readable from JavaScript: document.cookie, storage, window globals.
  const js = await page.evaluate(() => ({
    cookie: document.cookie,
    local: JSON.stringify({ ...localStorage }),
    session: JSON.stringify({ ...sessionStorage }),
    globals: Object.keys(window).filter((k) => /token|secret|key|ref|session|csrf/i.test(k)),
    inlineScripts: document.querySelectorAll('script:not([src])').length,
    inlineStyles: document.querySelectorAll('[style]').length + document.querySelectorAll('style').length,
  }));
  expect(js.cookie).toBe('');
  expect(js.local).toBe('{}');
  expect(js.session).toBe('{}');
  expect(js.inlineScripts).toBe(0);
  expect(js.inlineStyles).toBe(0);
  const pageHtml = await page.content();

  // 3. Every response body the browser received, and the page itself, is free of credentials and references.
  expect(bodies.some((b) => b.url.endsWith('.js'))).toBe(true); // the bundle was scanned
  for (const { url, text } of bodies) {
    for (const f of forbidden) expect(text.includes(f), `credential found in ${new URL(url).pathname}`).toBe(false);
    expect(text, `requester reference in ${new URL(url).pathname}`).not.toMatch(/pgg_rsr_/);
    expect(text, `integration key shape in ${new URL(url).pathname}`).not.toMatch(/itk_[A-Za-z0-9_-]{20,}/);
    expect(text, `private key in ${new URL(url).pathname}`).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
  }
  for (const f of forbidden) expect(pageHtml.includes(f)).toBe(false);
  expect(pageHtml).not.toMatch(/pgg_rsr_/);

  // 4. The browser never sends an integration or agent credential, and never talks to the gateway or agent directly.
  const sent = requestHeaders.join('\n');
  for (const f of forbidden) expect(sent.includes(f)).toBe(false);
  expect(sent).not.toMatch(/x-pgg-requester-session/i);
  expect(sent + bodies.map((b) => b.text).join('\n') + pageHtml).not.toMatch(/requester_handle/);
  expect(bodies.every((b) => !/\/gw\/v1\/|\/agent\/v1\//.test(b.url))).toBe(true);

  // 5. Security headers on the application shell.
  const shell = await page.request.get('/');
  expect(shell.headers()['content-security-policy']).toContain("default-src 'self'");
  expect(shell.headers()['strict-transport-security']).toBeDefined();
  expect(shell.headers()['x-content-type-options']).toBe('nosniff');

  // 6. A forged state-changing call from page script is refused (no CSRF token, wrong content type) and the session survives.
  const forged = await page.evaluate(async () => {
    const a = await fetch('/api/v1/logout', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
    const b = await fetch('/api/v1/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    return [a.status, b.status];
  });
  expect(forged[0]).toBe(415);
  expect(forged[1]).toBe(403);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Requests' })).toBeVisible();
});
