import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Harness } from './harness';
import { createResetCheckEnv, type ResetEnv } from './reset-kit';
import { refundKit } from './refund-kit';
// EX-1 (checkpoint 31 follow-up, owner-approved option b): a FRESHLY seeded environment has no integration without its version, owner or vendor, and the data-derived exception notice is not derived. It runs
// on the disposable pgg_reset_check, created from the seed file and nothing else, because the shared pgg_test holds integrations that other test files add on purpose (N-01, P-03) without metadata.
let re: ResetEnv;
let h: Harness;
beforeAll(async () => {
  re = await createResetCheckEnv();
  h = await re.harness();
}, 120_000);
afterAll(async () => {
  await h?.close();
  await re?.drop();
});
const limitations = async () => {
  const r = await refundKit(h).api('demo-admin', 'GET', '/api/v1/limitations');
  expect(r.status).toBe(200);
  return r.json as { dataDerived: { id: string; text: string }[]; items: unknown[] };
};

describe('EX-1: a freshly seeded environment', () => {
  it('has exactly one integration, with its version, owner and vendor, and no integration lacks any of them', async () => {
    const all = await re.owner<{ id: string; name: string; version: string | null; owner_account_id: string | null; vendor_id: string | null; registered_by: string | null }>(
      'select id, name, version, owner_account_id, vendor_id, registered_by from integrations');
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: '00000000-0000-4000-8000-0000000000e1', name: 'Support & Refund Demo Integration', version: '1.0.0-demo', owner_account_id: '00000000-0000-4000-8000-0000000000a3', registered_by: null });
    expect(all[0]!.vendor_id).toBeTruthy();
    expect((await re.owner<{ n: string }>('select count(*) n from integrations where version is null or owner_account_id is null or vendor_id is null'))[0]!.n).toBe('0');
  });
  it('derives no exception notice, while the Limitations list itself is still served', async () => {
    const l = await limitations();
    expect(l.dataDerived).toEqual([]);
    expect(l.items.length).toBeGreaterThan(10);
  });
  it('positive control: an operator-seeded integration WITHOUT its metadata makes the notice appear, so the empty result above means something', async () => {
    // A write to a governance table needs the exclusive governance lock (the guard trigger), as every governance mutation takes it.
    await re.owner(`begin; select pg_advisory_xact_lock(5201);
      insert into integrations (id, name, description, agent_id, key_hash, status)
      values ('00000000-0000-4000-8000-0000000000e7', 'Control integration without metadata', 'test control', '00000000-0000-4000-8000-0000000000d1', null, 'ACTIVE'); commit`);
    const l = await limitations();
    expect(l.dataDerived.map((n) => n.id)).toEqual(['ex-1']);
  });
});
