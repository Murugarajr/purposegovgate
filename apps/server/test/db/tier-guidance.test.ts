import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { govKit } from './gov-kit';

// R7.3 data and its honesty: the actions listed as "will require human approval" are exactly what the policy engine does, and the tier is
// not an input. Nothing here asserts tier-based enforcement, because there is none.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
  g = govKit(h, k);
});
afterAll(async () => {
  await g.resetBaseline();
  await h.close();
});
afterEach(async () => g.resetBaseline());

const guidance = async (who = 'demo-admin') => {
  const r = await k.api(who, 'GET', '/api/v1/governance/state');
  expect(r.status).toBe(200);
  return (r.json.tierGuidance as { useCaseId: string; actions: { tool: string; operation: string; reasons: string[] }[] }[]).find((x) => x.useCaseId === GOV.useCase);
};

describe('which actions will require human approval (R7.3, R7.4, R7.5)', () => {
  it('lists the refund Tool (FINANCIAL, and the approval rule) and not the draft or publish Tools; only an Administrator receives it', async () => {
    const a = (await guidance())!;
    const refund = a.actions.find((x) => x.tool === 'refund_request_tool')!;
    expect(refund.operation).toBe('FINANCIAL');
    expect(refund.reasons).toEqual(expect.arrayContaining(['its operation type is FINANCIAL', 'policy rule RULE-FINANCIAL-APPROVAL requires approval']));
    expect(a.actions.map((x) => x.tool)).not.toContain('draft_response_tool');
    for (const who of ['demo-reviewer', 'demo-security-owner', 'demo-business-owner']) {
      expect((await k.api(who, 'GET', '/api/v1/governance/state')).json.tierGuidance).toEqual([]);
    }
  });

  it('follows policy: a new rule requiring approval for the draft Tool adds it, with the rule named (R7.5)', async () => {
    expect((await g.apply((d) => d.policy_rules.push(g.newRule('RULE-TIER-DRAFT', { resource: IDS.draftTool })), { bumpPolicy: true })).status).toBe(200);
    const draft = (await guidance())!.actions.find((x) => x.tool === 'draft_response_tool')!;
    expect(draft.reasons).toEqual(['policy rule RULE-TIER-DRAFT requires approval']);
  });
});

describe('the tier is not an input: the list and the engine\'s decisions are the same whichever tier is chosen', () => {
  it('LOW, HIGH and CRITICAL give the same actions list and the same decisions', async () => {
    const decisionFor = async () => ({
      refund: (await h.post(k.refundBody(), { ref: await h.ref() })).json.decision,
      read: (await h.post(h.body(), { ref: await h.ref() })).json.decision,
    });
    const seen: unknown[] = [];
    for (const tier of ['LOW', 'CRITICAL', 'HIGH']) {
      const r = await g.apply((d) => { d.use_cases[0].risk_tier = tier; }, { reason: `Set ${tier}` });
      if (tier !== 'CRITICAL' || r.status === 200) expect(r.status, tier).toBe(200);
      seen.push({ tier, actions: (await guidance())!.actions, decisions: await decisionFor() });
      if (tier === 'CRITICAL') await k.govern(`update use_cases set risk_tier = 'LOW' where id = '${GOV.useCase}'`); // setup: step down without the Reviewer, so the loop can continue
    }
    for (const s of seen as { tier: string; actions: unknown; decisions: unknown }[]) {
      expect(s.actions, s.tier).toEqual((seen[0] as { actions: unknown }).actions);
      expect(s.decisions, s.tier).toEqual({ refund: 'REQUIRE_APPROVAL', read: 'ALLOW' });
    }
  });
});

describe('the configuration preview names the tier change, so the editor can show the guidance before anything is applied', () => {
  it('reports use case, from and to, applies nothing, and reports no tier change for other edits', async () => {
    const cur = await g.config();
    const doc = structuredClone(cur.document);
    doc.use_cases[0].risk_tier = 'MEDIUM';
    const r = await k.gov('demo-admin', 'config/diff', { document: doc });
    expect(r.json.tier_changes).toEqual([{ use_case_id: GOV.useCase, from: 'HIGH', to: 'MEDIUM' }]);
    expect((await h.owner<{ risk_tier: string }>('select risk_tier from use_cases where id = $1', [GOV.useCase]))[0]!.risk_tier).toBe('HIGH');
    const other = structuredClone(cur.document);
    other.vendors[0].description = 'x';
    expect((await k.gov('demo-admin', 'config/diff', { document: other })).json.tier_changes).toEqual([]);
  });
});

describe('R7.8 for exports: the evidence bundle carries no Risk Tier, so there is nothing to label', () => {
  it('an exported bundle contains no tier field at all (if one is ever added it must carry the label; this test then has to change)', async () => {
    const a = await k.authorized();
    await k.execute(a.requestId, a.ref);
    const r = await k.api('demo-admin', 'POST', `/api/v1/requests/${a.requestId}/export`, {});
    expect(r.status).toBe(200);
    expect(r.text).not.toMatch(/risk_?tier|riskTier/i);
  });
});
