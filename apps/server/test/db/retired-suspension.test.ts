import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';
import { govKit } from './gov-kit';

// Review item 2: an agent that is retired while suspended. The suspension row is HISTORY (who suspended it, why, when): for an agent,
// enforcement is the agent's own status, so the row is not an enforcement marker. It stays, unresumed and undeleted. Retirement is final:
// Resume cannot undo it, nothing is restored, and the read model and UI do not offer a resume. Nothing here is a reactivation workflow.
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

const agentStatus = async () => (await h.owner<{ status: string }>('select status from agents where id = $1', [IDS.agent]))[0]!.status;
let mine = '';
const rows = () => h.owner<{ suspension_id: string; resumed_at: Date | null; reason: string }>('select suspension_id, resumed_at, reason from suspensions where agent_id = $1 and suspension_id = $2', [IDS.agent, mine]);

describe('retired while suspended', () => {
  it('keeps the suspension as history, cannot be undone by Resume, restores nothing, and is not offered as resumable', async () => {
    const approved = await k.authorized();
    const pending = await k.submit();
    expect((await k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'Misbehaving' })).status).toBe(200);
    const suspensionId = (await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null and agent_id = $1', [IDS.agent]))[0]!.suspension_id;

    mine = suspensionId;
    // While SUSPENDED, the read model shows it as enforcing and resumable.
    const during = (await k.api('demo-admin', 'GET', '/api/v1/governance/state')).json.suspensions.find((s: any) => s.id === suspensionId);
    expect(during).toMatchObject({ open: true, superseded: false });

    const retire = await g.apply((d) => { d.agents[0].status = 'RETIRED'; }, { reason: 'Withdrawn from operation' });
    expect(retire.status).toBe(200);
    expect(await agentStatus()).toBe('RETIRED');

    // 1. History is kept: the row is still there, never resumed, never deleted.
    const kept = await rows();
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ suspension_id: suspensionId, resumed_at: null, reason: 'Misbehaving' });
    expect((await h.owner<{ ok: boolean }>(`select has_table_privilege('pgg_app', 'pgg.suspensions', 'DELETE') as ok`))[0]!.ok).toBe(false); // the application cannot delete a suspension record at all
    expect((await rows())).toHaveLength(1);

    // 2. The read model no longer calls it open or resumable, and says why.
    const after = (await k.api('demo-admin', 'GET', '/api/v1/governance/state')).json;
    expect(after.suspensions.find((s: any) => s.id === suspensionId)).toMatchObject({ open: false, superseded: true, resumedAt: null });
    expect(after.agents.find((a: any) => a.id === IDS.agent).status).toBe('RETIRED');

    // 3. Retirement cannot be undone by Resume, and Resume cannot set a retired agent ACTIVE.
    const resume = await k.gov('demo-admin', `suspensions/${suspensionId}/resume`, { reason: 'Please reactivate' });
    expect(resume.status).toBe(409);
    expect(resume.json.error).toBe('NOT_SUSPENDED');
    expect(resume.json.explanation).toMatch(/RETIRED/);
    expect(await agentStatus()).toBe('RETIRED');
    expect((await rows())[0]!.resumed_at).toBeNull();
    // ... and no other route reactivates it: configuration refuses RETIRED to anything else, and SUSPENDED/ACTIVE alike.
    for (const to of ['ACTIVE', 'SUSPENDED', 'DRAFT']) {
      const r = await g.apply((d) => { d.agents[0].status = to; });
      expect(r.status, to).toBe(422);
      expect(r.json.problems.map((p: any) => p.code), to).toContain('INVALID_LIFECYCLE_TRANSITION');
    }
    expect((await k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'again' })).json.error).toBe('AGENT_NOT_ACTIVE_STATE');
    expect(await agentStatus()).toBe('RETIRED');

    // 4. Pending approvals were not restored by any of this: they were closed when the agent was suspended and stay closed.
    for (const x of [approved, pending]) expect(await k.requestOf(x.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'AGENT_NOT_ACTIVE' });
    expect((await k.approvalOf(approved.requestId))!.status).toBe('INVALIDATED');
    expect((await k.taskOf(pending.requestId))!.status).toBe('INVALIDATED');
    expect((await k.execute(approved.requestId, approved.ref)).json).toMatchObject({ status: 'DENIED', primary_reason_code: 'AGENT_NOT_ACTIVE' });
    expect(await k.refundRows(approved.requestId)).toBe(0);
    // A new request from the retired agent is denied.
    expect((await h.post(k.refundBody(), { ref: await h.ref() })).json).toMatchObject({ decision: 'DENY', primary_reason_code: 'AGENT_NOT_ACTIVE' });
  });
});
