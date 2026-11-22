import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, api, type GovernanceState, type PlanSummary } from './api';
import { TierBadge, TierGuidance, TierLegend } from './Tier';
import { TIERS, type Tier } from './tier-text';

/**
 * Governance actions (task 15). Every control here only SENDS a request; the server decides, per request, from the current account and
 * the current owner assignments. A control being visible is never authority, and a hidden one is not protection: it only keeps the
 * view tidy for people who cannot use it. There is deliberately NO control that releases a blocked request.
 */
const OPERATIONS = ['READ', 'WRITE', 'EXTERNAL_COMMUNICATION', 'FINANCIAL', 'DEPLOYMENT', 'DESTRUCTIVE'];
const ROLE_LABEL: Record<string, string> = { BUSINESS_OWNER: 'Business Owner', DATA_OWNER: 'Data Owner', SECURITY_OWNER: 'Security Owner', LEGAL_OWNER: 'Legal Owner' };

type Msg = { kind: 'ok' | 'error'; text: string; problems?: { code: string; message: string }[] } | null;

function describe(err: unknown): Msg {
  if (!(err instanceof ApiError)) return { kind: 'error', text: 'Something went wrong. Nothing was changed.' };
  const b = err.body ?? {};
  const explanation = typeof b.explanation === 'string' ? b.explanation : null;
  const problems = Array.isArray(b.details) ? (b.details as { field: string; message: string }[]).map((d) => ({ code: d.field, message: d.message })) : Array.isArray(b.problems) ? (b.problems as { code: string; message: string }[]).map((p) => ({ code: 'field' in p ? String((p as unknown as { field: string }).field) : p.code, message: p.message })) : Array.isArray(b.issues) ? (b.issues as { path: string; message: string }[]).map((i) => ({ code: 'INVALID', message: `${i.path}: ${i.message}` })) : undefined;
  const text = err.code === 'GOVERNANCE_LOCK_TIMEOUT'
    ? 'The governance lock was busy, so the change was NOT made. Nothing changed. Wait a moment and try again.'
    : err.code === 'GOVERNANCE_NOT_AUTHORIZED' ? 'You are not authorized to do this.'
    : explanation ?? `The change was not made (${err.code}). Nothing changed.`;
  return { kind: 'error', text, problems };
}

function useAction(reload: () => Promise<void>) {
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ kind: 'ok', text: done });
      await reload();
    } catch (err) {
      setMsg(describe(err));
    } finally {
      setBusy(false);
    }
  };
  return { msg, busy, run, setMsg };
}
const Note = ({ msg }: { msg: Msg }) =>
  msg ? (
    <div role={msg.kind === 'error' ? 'alert' : 'status'} className={msg.kind === 'error' ? 'error' : 'muted'}>
      {msg.text}
      {msg.problems && <ul className="problems">{msg.problems.map((p, i) => <li key={i}><code>{p.code}</code> {p.message}</li>)}</ul>}
    </div>
  ) : null;
const Section = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => (
  <section className="gov-section card" aria-labelledby={id}>
    <h2 id={id}>{title}</h2>
    {children}
  </section>
);
const form = (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  return new FormData(e.currentTarget);
};
const val = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const useCaseName = (s: GovernanceState, id: string | null) => s.useCases.find((u) => u.id === id)?.name ?? id ?? '';

export function Governance({ roles }: { roles: string[] }) {
  const [state, setState] = useState<GovernanceState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const has = (r: string) => roles.includes(r);
  const admin = has('Administrator');
  const reviewer = has('Reviewer');
  const securityOrAdmin = admin || has('Security Owner');
  const requester = has('Business Owner') || has('Data Owner') || has('Legal Owner');
  const load = useCallback(async () => {
    try {
      setState(await api.govState());
      setError(null);
    } catch {
      setError('The governance view could not be loaded.');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (error) return <p role="alert" className="error">{error}</p>;
  if (!state) return <p role="status" className="muted">Loading…</p>;
  return (
    <section aria-labelledby="gov-h">
      <h1 id="gov-h">Governance actions</h1>
      <p className="muted">Configuration version {state.configVersion}. Server time {state.serverTime}. Each change is checked again by the server and recorded in the audit trail.</p>
      {securityOrAdmin && <Suspensions state={state} reload={load} admin={admin} />}
      {requester && <SuspensionRequests state={state} reload={load} canDecide={securityOrAdmin} />}
      {!requester && securityOrAdmin && <SuspensionRequests state={state} reload={load} canDecide />}
      {admin && <Owners state={state} reload={load} />}
      {admin && <Tiers state={state} reload={load} />}
      {admin && <Permissions state={state} reload={load} />}
      {admin && <Integrations state={state} reload={load} />}
      {admin && <Config reload={load} state={state} />}
      {(admin || reviewer) && <Proposals state={state} reload={load} canDecide={reviewer} />}
      {(admin || reviewer || has('Security Owner')) && <Blocked state={state} reload={load} />}
    </section>
  );
}

function Suspensions({ state, reload, admin }: { state: GovernanceState; reload: () => Promise<void>; admin: boolean }) {
  const a = useAction(reload);
  void admin;
  return (
    <Section id="gov-susp" title="Suspend and resume">
      <div className="table-scroll"><table aria-label="Agents">
        <thead><tr><th scope="col">Agent</th><th scope="col">Use case</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
        <tbody>
          {state.agents.map((ag) => {
            const open = state.suspensions.find((s) => s.open && s.agentId === ag.id);
            const superseded = state.suspensions.some((s) => s.superseded && s.agentId === ag.id);
            return (
              <tr key={ag.id}>
                <td>{ag.name}</td><td>{useCaseName(state, ag.useCaseId)}</td>
                <td>
                  {ag.status}
                  {superseded && <span className="note">Retired while suspended. The suspension is kept as history and cannot be resumed.</span>}
                </td>
                <td>
                  {ag.status === 'RETIRED' ? <span className="muted">Retired. This is final.</span> : <form className="gov-form" onSubmit={(e) => { const f = form(e); void a.run(() => (open ? api.govPost(`suspensions/${open.id}/resume`, { reason: val(f, 'reason') }) : api.govPost('suspensions', { target_type: 'AGENT', agent_id: ag.id, reason: val(f, 'reason') })), open ? 'Agent resumed. Nothing was restored: new requests and approvals are needed.' : 'Agent suspended. Open requests were denied.'); }}>
                    <label>Reason<input name="reason" required maxLength={500} aria-label={`Reason for ${ag.name}`} /></label>
                    <button type="submit" disabled={a.busy || (!open && ag.status !== 'ACTIVE')}>{open ? 'Resume' : 'Suspend'}</button>
                  </form>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table></div>
      <h3>Action categories</h3>
      {state.suspensions.filter((s) => s.open && s.targetType === 'ACTION_CATEGORY').map((s) => (
        <form key={s.id} className="gov-form" onSubmit={(e) => { const f = form(e); void a.run(() => api.govPost(`suspensions/${s.id}/resume`, { reason: val(f, 'reason') }), 'Category resumed.'); }}>
          <span>{useCaseName(state, s.useCaseId)}: <strong>{s.operation}</strong> suspended ({s.reason})</span>
          <label>Reason<input name="reason" required maxLength={500} aria-label={`Reason to resume ${s.operation}`} /></label>
          <button type="submit" disabled={a.busy}>Resume category</button>
        </form>
      ))}
      <form className="gov-form" aria-label="Suspend a category" onSubmit={(e) => { const f = form(e); void a.run(() => api.govPost('suspensions', { target_type: 'ACTION_CATEGORY', use_case_id: val(f, 'uc'), operation: val(f, 'op'), reason: val(f, 'reason') }), 'Category suspended. Open requests in it were denied.'); }}>
        <label>Use case<select name="uc">{state.useCases.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label>Category<select name="op">{OPERATIONS.map((o) => <option key={o}>{o}</option>)}</select></label>
        <label>Reason<input name="reason" required maxLength={500} /></label>
        <button type="submit" disabled={a.busy}>Suspend category</button>
      </form>
      <Note msg={a.msg} />
    </Section>
  );
}

function SuspensionRequests({ state, reload, canDecide }: { state: GovernanceState; reload: () => Promise<void>; canDecide: boolean }) {
  const a = useAction(reload);
  return (
    <Section id="gov-req" title="Suspension requests">
      <p className="muted">A request has no effect until an Administrator or the use case&apos;s Security Owner applies it.</p>
      <form className="gov-form" aria-label="Request a suspension" onSubmit={(e) => { const f = form(e); void a.run(() => api.govPost('suspension-requests', { target_type: 'AGENT', agent_id: val(f, 'agent'), reason: val(f, 'reason') }), 'Request submitted. Nothing is enforced yet.'); }}>
        <label>Agent<select name="agent">{state.agents.map((ag) => <option key={ag.id} value={ag.id}>{ag.name}</option>)}</select></label>
        <label>Reason<input name="reason" required maxLength={500} /></label>
        <button type="submit" disabled={a.busy}>Submit request</button>
      </form>
      <div className="table-scroll"><table aria-label="Suspension requests">
        <thead><tr><th scope="col">Target</th><th scope="col">Reason</th><th scope="col">By</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
        <tbody>
          {state.suspensionRequests.length === 0 && <tr><td colSpan={5} className="muted">None.</td></tr>}
          {state.suspensionRequests.map((r) => (
            <tr key={r.id}>
              <td>{r.targetType === 'AGENT' ? state.agents.find((x) => x.id === r.agentId)?.name ?? r.agentId : `${useCaseName(state, r.useCaseId)} / ${r.operation}`}</td>
              <td>{r.reason}</td><td>{r.requestedBy}</td><td>{r.status}</td>
              <td>
                {r.status === 'OPEN' && r.mine && <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(() => api.govPost(`suspension-requests/${r.id}/withdraw`, {}), 'Request withdrawn.')}>Withdraw</button>}
                {r.status === 'OPEN' && canDecide && (
                  <form className="gov-form" onSubmit={(e) => { const f = form(e); const decision = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === 'DECLINE' ? 'DECLINE' : 'APPLY'; void a.run(() => api.govPost(`suspension-requests/${r.id}/decision`, { decision, reason: val(f, 'reason') }), decision === 'APPLY' ? 'Suspension applied.' : 'Request declined.'); }}>
                    <label>Reason<input name="reason" required maxLength={500} aria-label={`Decision reason for request ${r.id}`} /></label>
                    <button type="submit" value="APPLY" disabled={a.busy}>Apply</button>
                    <button type="submit" value="DECLINE" className="secondary" disabled={a.busy}>Decline</button>
                  </form>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <Note msg={a.msg} />
    </Section>
  );
}

function Owners({ state, reload }: { state: GovernanceState; reload: () => Promise<void> }) {
  const a = useAction(reload);
  return (
    <Section id="gov-owners" title="Accountable owners">
      <TierLegend />
      <div className="table-scroll"><table aria-label="Use cases and owners">
        <thead><tr><th scope="col">Use case</th><th scope="col">Status</th><th scope="col">Risk tier</th><th scope="col">Version</th>{Object.values(ROLE_LABEL).map((l) => <th key={l} scope="col">{l}</th>)}</tr></thead>
        <tbody>
          {state.useCases.map((u) => (
            <tr key={u.id}><td>{u.name}</td><td>{u.status}</td><td><TierBadge tier={u.riskTier} /></td><td>{u.version}</td>{Object.keys(ROLE_LABEL).map((r) => <td key={r}>{u.owners[r]?.name ?? <span className="muted">unassigned</span>}</td>)}</tr>
          ))}
        </tbody>
      </table></div>
      <form className="gov-form" aria-label="Reassign an owner" onSubmit={(e) => { const f = form(e); void a.run(() => api.govPost('owners', { use_case_id: val(f, 'uc'), assignments: [{ role: val(f, 'role'), account_id: val(f, 'acct') || null }], reason: val(f, 'reason') }), 'Owner reassigned. Tasks and approvals that needed that role were invalidated.'); }}>
        <label>Use case<select name="uc">{state.useCases.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label>Role<select name="role">{Object.entries(ROLE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label>New owner<select name="acct">{state.accounts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>Reason<input name="reason" required maxLength={500} /></label>
        <button type="submit" disabled={a.busy}>Reassign</button>
      </form>
      <Note msg={a.msg} />
    </Section>
  );
}

/**
 * The tier-selection point (R7.2, R7.3). Choosing a tier shows the guidelines, the consequences and the actions that will require approval
 * BEFORE the Save button does anything. Saving goes through the same configuration apply as every other change, so lowering a CRITICAL
 * tier becomes a proposal for a different Reviewer and never takes effect here.
 */
function Tiers({ state, reload }: { state: GovernanceState; reload: () => Promise<void> }) {
  const a = useAction(reload);
  const [ucId, setUcId] = useState(state.useCases[0]?.id ?? '');
  const uc = state.useCases.find((u) => u.id === ucId);
  const [tier, setTier] = useState<Tier>((uc?.riskTier as Tier) ?? 'HIGH');
  if (!uc) return null;
  const actions = state.tierGuidance.find((g) => g.useCaseId === uc.id)?.actions ?? [];
  return (
    <Section id="gov-tier" title="Risk tier">
      <TierLegend />
      <form className="gov-form" aria-label="Choose a risk tier" onSubmit={(e) => { const f = form(e); void a.run(async () => {
        const c = await api.govConfig();
        const doc = c.document as { use_cases: { id: string; risk_tier: string }[] };
        doc.use_cases.find((u) => u.id === uc.id)!.risk_tier = tier;
        const r = await api.govPost<{ applied: boolean; risk_tier_proposal_id?: string }>('config/apply', { base_config_version: c.config_version, reason: val(f, 'reason'), document: doc });
        if (r.applied === false) a.setMsg({ kind: 'ok', text: `The tier was NOT lowered. A proposal was created (${r.risk_tier_proposal_id}) and waits for a different Reviewer.` });
      }, 'Risk tier saved. The use case version was incremented.'); }}>
        <label>Use case<select name="uc" value={ucId} onChange={(e) => { setUcId(e.target.value); setTier((state.useCases.find((u) => u.id === e.target.value)?.riskTier as Tier) ?? 'HIGH'); }}>{state.useCases.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label>Risk tier<select name="tier" value={tier} onChange={(e) => setTier(e.target.value as Tier)}>{TIERS.map((t) => <option key={t} value={t}>{t}</option>)}</select></label>
        <label>Reason<input name="reason" required maxLength={500} /></label>
        <button type="submit" disabled={a.busy || tier === uc.riskTier}>Save tier</button>
      </form>
      <p>Current tier of {uc.name}: <TierBadge tier={uc.riskTier} />. Chosen: <TierBadge tier={tier} />.</p>
      <TierGuidance tier={tier} actions={actions} />
      <Note msg={a.msg} />
    </Section>
  );
}

/**
 * R2.3 Integrations. Registration records METADATA only. This page never asks for, receives or displays an integration key: a credential is issued
 * only by the operator on the server, and the browser sees nothing but whether one has been issued. Retiring is final and is the only way to end an
 * integration; a replacement is a new integration with its own identity and key.
 */
function Integrations({ state, reload }: { state: GovernanceState; reload: () => Promise<void> }) {
  const a = useAction(reload);
  return (
    <Section id="gov-integrations" title="Integrations">
      <p className="muted">An integration is the registered runtime that submits requests for an agent. Registering one records its details only. It cannot submit anything until the operator issues it a credential on the server. No key is ever shown in this application.</p>
      <div className="table-scroll"><table aria-label="Integrations">
        <thead><tr><th scope="col">Name</th><th scope="col">Vendor</th><th scope="col">Version</th><th scope="col">Owner</th><th scope="col">Agent</th><th scope="col">Status</th><th scope="col">Credential</th><th scope="col">Action</th></tr></thead>
        <tbody>
          {state.integrations.map((i) => (
            <tr key={i.id}>
              <td>{i.name}<div className="muted">{i.description}</div></td>
              <td>{i.vendor ?? <span className="muted">not recorded</span>}</td>
              <td>{i.version ?? <span className="muted">not recorded</span>}</td>
              <td>{i.owner ?? <span className="muted">not recorded</span>}</td>
              <td>{i.agent}</td>
              <td>{i.status}</td>
              <td>{i.credential === 'ISSUED' ? 'Issued by the operator' : 'Not issued: cannot authenticate'}</td>
              <td>
                {i.status === 'ACTIVE' && (
                  <form className="gov-form" onSubmit={(e) => { const f = form(e); void a.run(() => api.govPost(`integrations/${i.id}/retire`, { reason: val(f, 'reason') }), 'Integration retired. It can no longer authenticate, and its open local requests were closed.'); }}>
                    <label>Reason<input name="reason" required maxLength={500} aria-label={`Reason to retire ${i.name}`} /></label>
                    <button type="submit" disabled={a.busy}>Retire</button>
                  </form>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <h3>Register an integration</h3>
      <form
        className="gov-form"
        aria-label="Register an integration"
        onSubmit={(e) => {
          const f = form(e);
          const target = e.currentTarget;
          void a.run(async () => {
            await api.govPost('integrations', {
              name: val(f, 'name'), vendor_id: val(f, 'vendor_id'), version: val(f, 'version'), owner_account_id: val(f, 'owner_account_id'),
              description: val(f, 'description'), agent_id: val(f, 'agent_id'), status: val(f, 'status'),
            });
            target.reset();
          }, 'Integration registered. It has no credential yet. Ask the operator to issue one on the server.');
        }}
      >
        <label>Name<input name="name" maxLength={200} /></label>
        <label>Vendor
          <select name="vendor_id" defaultValue=""><option value="">Choose a vendor</option>{state.vendors.filter((v) => v.status === 'ACTIVE').map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
        </label>
        <label>Version<input name="version" maxLength={100} /></label>
        <label>Owner
          <select name="owner_account_id" defaultValue=""><option value="">Choose an owner</option>{state.accounts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
        </label>
        <label>Agent
          <select name="agent_id" defaultValue=""><option value="">Choose an agent</option>{state.agents.filter((x) => x.status !== 'RETIRED').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        </label>
        <label>Description<input name="description" maxLength={2000} /></label>
        <label>Status
          <select name="status" defaultValue="ACTIVE"><option value="ACTIVE">ACTIVE</option><option value="RETIRED">RETIRED</option></select>
        </label>
        <button type="submit" disabled={a.busy}>Register integration</button>
      </form>
      <Note msg={a.msg} />
    </Section>
  );
}
function Permissions({ state, reload }: { state: GovernanceState; reload: () => Promise<void> }) {
  const a = useAction(reload);
  return (
    <Section id="gov-perm" title="Permissions">
      <div className="table-scroll"><table aria-label="Permissions">
        <thead><tr><th scope="col">Agent</th><th scope="col">Resource</th><th scope="col">Operation</th><th scope="col">Valid until</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
        <tbody>
          {state.permissions.map((p) => (
            <tr key={p.id}>
              <td>{p.agent}</td><td>{p.resource}</td><td>{p.operation}</td><td>{p.validUntil.slice(0, 10)}</td><td>{p.status}</td>
              <td>
                {p.status === 'ACTIVE' && (
                  <form className="gov-form" onSubmit={(e) => { const f = form(e); void a.run(() => api.govPost('permissions/revoke', { permission_id: p.id, reason: val(f, 'reason') }), 'Permission revoked. A revoked Permission is never reinstated.'); }}>
                    <label>Reason<input name="reason" required maxLength={500} aria-label={`Reason to revoke the ${p.operation} permission on ${p.resource}`} /></label>
                    <button type="submit" disabled={a.busy}>Revoke</button>
                  </form>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <Note msg={a.msg} />
    </Section>
  );
}

function Config({ reload, state }: { reload: () => Promise<void>; state: GovernanceState }) {
  const [text, setText] = useState('');
  const [base, setBase] = useState<number | null>(null);
  const [plan, setPlan] = useState<PlanSummary | null>(null);
  const a = useAction(reload);
  const parse = (): unknown | null => {
    try {
      return JSON.parse(text);
    } catch {
      a.setMsg({ kind: 'error', text: 'The document is not valid JSON.' });
      return null;
    }
  };
  const loadCurrent = () => a.run(async () => {
    const c = await api.govConfig();
    setText(JSON.stringify(c.document, null, 2));
    setBase(c.config_version);
    setPlan(null);
  }, 'Loaded the current governance document.');
  return (
    <Section id="gov-config" title="Configuration">
      <p className="muted">Edit the governance document (no accounts, credentials or fixtures). Preview shows the difference; apply recomputes it under the governance lock and rejects a document based on an older version. Lowering a CRITICAL risk tier creates a proposal and must be submitted alone.</p>
      <TierLegend />
      <button type="button" onClick={() => void loadCurrent()} disabled={a.busy}>Load current document</button>
      {base !== null && <span className="muted"> Based on version {base}.</span>}
      <label className="sr-only" htmlFor="gov-json">Governance document (JSON)</label>
      <textarea id="gov-json" className="json" value={text} onChange={(e) => { setText(e.target.value); setPlan(null); }} spellCheck={false} />
      <form className="gov-form" onSubmit={(e) => { const f = form(e); const doc = parse(); if (doc === null || base === null) return; void a.run(async () => {
        const r = await api.govPost<{ applied: boolean; risk_tier_proposal_id?: string; config_version?: number }>('config/apply', { base_config_version: base, reason: val(f, 'reason'), document: doc });
        if (r.applied === false) a.setMsg({ kind: 'ok', text: `The tier was NOT lowered. A proposal was created (${r.risk_tier_proposal_id}) and waits for a different Reviewer.` });
        else if (typeof r.config_version === 'number') setBase(r.config_version);
      }, 'Applied. Configuration version updated. Reload the document before editing again.'); }}>
        <label>Reason<input name="reason" required maxLength={500} /></label>
        <button type="button" className="secondary" disabled={a.busy || !text} onClick={() => { const doc = parse(); if (doc !== null) void a.run(async () => setPlan(await api.govDiff(doc)), 'Preview computed (not authoritative; apply recomputes it).'); }}>Preview changes</button>
        <button type="submit" disabled={a.busy || base === null}>Apply</button>
      </form>
      {plan && (
        <div aria-label="Preview">
          {plan.tier_changes.map((t) => (
            <div key={t.use_case_id}>
              <p>Risk tier change for {useCaseName(state, t.use_case_id)}: <TierBadge tier={t.from} /> to <TierBadge tier={t.to} />. Read the guidance before applying.</p>
              <TierGuidance tier={t.to as Tier} actions={state.tierGuidance.find((g) => g.useCaseId === t.use_case_id)?.actions ?? []} />
            </div>
          ))}
          {plan.problems.length > 0 && <ul className="problems error" role="alert">{plan.problems.map((p, i) => <li key={i}><code>{p.code}</code> {p.message}</li>)}</ul>}
          <div className="table-scroll"><table aria-label="Changes">
            <thead><tr><th scope="col">Section</th><th scope="col">Entry</th><th scope="col">Change</th><th scope="col">Fields</th></tr></thead>
            <tbody>
              {plan.changes.length === 0 && <tr><td colSpan={4} className="muted">No changes.</td></tr>}
              {plan.changes.map((c, i) => <tr key={i}><td>{c.section}</td><td><code>{c.key}</code></td><td>{c.op}</td><td>{c.fields.join(', ') || '-'}</td></tr>)}
            </tbody>
          </table></div>
        </div>
      )}
      <Note msg={a.msg} />
    </Section>
  );
}

function Proposals({ state, reload, canDecide }: { state: GovernanceState; reload: () => Promise<void>; canDecide: boolean }) {
  const a = useAction(reload);
  return (
    <Section id="gov-prop" title="Risk-tier downgrade proposals">
      <TierLegend />
      <p className="muted">A downgrade from CRITICAL needs a Reviewer other than the proposer. You approve exactly the digest shown here.</p>
      <div className="table-scroll"><table aria-label="Risk-tier proposals">
        <thead><tr><th scope="col">Use case</th><th scope="col">Change</th><th scope="col">Reason</th><th scope="col">Proposed by</th><th scope="col">Digest</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
        <tbody>
          {state.proposals.length === 0 && <tr><td colSpan={7} className="muted">None.</td></tr>}
          {state.proposals.map((p) => (
            <tr key={p.id}>
              <td>{p.useCase}</td><td><TierBadge tier={p.fromTier} /> to <TierBadge tier={p.toTier} /></td><td>{p.reason}</td><td>{p.proposedBy}</td><td><code title={p.digest}>{p.digest.slice(0, 12)}…</code></td><td>{p.status}</td>
              <td>
                {p.status === 'PENDING' && canDecide && (p.mine
                  ? <span className="muted">You proposed this, so you cannot decide it.</span>
                  : <>
                      <button type="button" disabled={a.busy} onClick={() => void a.run(() => api.govPost(`risk-tier-proposals/${p.id}/decision`, { decision: 'APPROVE', proposed_change_digest: p.digest }), 'Approved and applied.')}>Approve</button>{' '}
                      <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(() => api.govPost(`risk-tier-proposals/${p.id}/decision`, { decision: 'REJECT', proposed_change_digest: p.digest }), 'Rejected. The tier stays CRITICAL.')}>Reject</button>
                    </>)}
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <Note msg={a.msg} />
    </Section>
  );
}

function Blocked({ state, reload }: { state: GovernanceState; reload: () => Promise<void> }) {
  const a = useAction(reload);
  return (
    <Section id="gov-blocked" title="Blocked requests">
      <p className="muted">These requests are not executed because the effect of a change on them cannot be determined. You can re-evaluate them or invalidate them. There is no way to release one by hand.</p>
      <div className="table-scroll"><table aria-label="Blocked requests">
        <thead><tr><th scope="col">Request</th><th scope="col">Agent</th><th scope="col">Was</th><th scope="col">Unresolved causes</th><th scope="col">Expires</th><th scope="col">Action</th></tr></thead>
        <tbody>
          {state.blocked.length === 0 && <tr><td colSpan={6} className="muted">None.</td></tr>}
          {state.blocked.map((b) => (
            <tr key={b.requestId}>
              <td><a href={`#/requests/${b.requestId}`}>{b.requestId.slice(0, 8)}…</a></td><td>{b.agent}</td><td>{b.previousStatus}</td>
              <td>{b.causes.length === 0 ? <span className="muted">none recorded</span> : <ul>{b.causes.map((c) => <li key={c.causeId}>{c.kind} <code>{c.entityId}</code> (config {c.configVersion ?? '-'})</li>)}</ul>}</td>
              <td>{b.expiresAt ? b.expiresAt.slice(0, 16).replace('T', ' ') : '-'}{b.expiryReached && <span className="note">Expiry time reached; recording pending</span>}</td>
              <td>
                <button type="button" disabled={a.busy} onClick={() => void a.run(() => api.govPost(`blocked/${b.requestId}/reevaluate`, {}), 'Re-evaluated.')}>Re-evaluate</button>
                <form className="gov-form" onSubmit={(e) => { const f = form(e); void a.run(() => api.govPost(`blocked/${b.requestId}/invalidate`, { reason: val(f, 'reason') }), 'Invalidated. The request is denied.'); }}>
                  <label>Reason<input name="reason" required maxLength={500} aria-label={`Reason to invalidate ${b.requestId}`} /></label>
                  <button type="submit" className="secondary" disabled={a.busy}>Invalidate</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <Note msg={a.msg} />
    </Section>
  );
}
