import { LIMITATIONS } from '@pgg/core/read-model';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, api } from './api';
import { Icon } from './Icons';
import { LimitationGroups, LimitationsIntro, LiveExceptionNotices } from './Limitations';
import { TierBadge, TierLegend } from './Tier';
import { errorText, formatTime, type Tone } from './text';
import type { AgentDetail, AlertDto, AssetDetail, AssetItem, AuditSearchBody, DashboardBody, InvList, LimitationsBody } from './views-types';
// S5 views: the Dashboard with the Recorded Inventory, Agent detail and scope, asset detail, audit search and the Limitations view (tasks 24, R20, R25). Every list here arrives already filtered by
// the server for the signed-in person; this code only displays it, with a distinct loading, empty and error state (R20.5). Themed labels are heading text only and always carry the plain term.
export const errorOf = (e: unknown) =>
  e instanceof ApiError ? (typeof e.body?.explanation === 'string' ? e.body.explanation : errorText(e.code, e.status)) : errorText('', -1);
/** A themed heading: the themed label with the plain governance term beside it (R21.6). */
export const Themed = ({ theme, plain }: { theme: string; plain: string }) => (
  <>
    {theme} <span className="plain">({plain})</span>
  </>
);
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await fn());
    } catch (err) {
      setError(errorOf(err));
    }
  }, deps);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, error, reload: load };
}
export const Loading = () => <p role="status" className="muted">Loading…</p>;
export const ErrorNote = ({ text }: { text: string }) => <p role="alert" className="error">{text}</p>;
const Section = ({ id, title, children }: { id: string; title: ReactNode; children: ReactNode }) => (
  <section className="view-section" aria-labelledby={id}>
    <h2 id={id}>{title}</h2>
    {children}
  </section>
);
const NotRecorded = ({ text }: { text: string }) => <span className="not-recorded">{text}</span>;
function Owner({ item }: { item: AssetItem }) {
  return item.owner ? <>{item.owner.name}</> : <NotRecorded text={item.ownerLabel} />; // EX-1: "Owner not recorded", never an invented owner
}
const detailHref = (type: string, id: string) => (type === 'DATASET' ? `#/assets/datasets/${id}` : type === 'TOOL' ? `#/assets/tools/${id}` : null);
function AssetTable({ caption, list, empty }: { caption: string; list: InvList<AssetItem>; empty: string }) {
  if (list.total === 0) return <p className="muted">{empty}</p>;
  return (
    <>
      <div className="table-scroll"><table aria-label={caption}>
        <thead>
          <tr><th scope="col">Name</th><th scope="col">Status</th><th scope="col">Version</th><th scope="col">Owner</th><th scope="col">Linked to a use case</th></tr>
        </thead>
        <tbody>
          {list.items.map((a) => {
            const href = detailHref(a.type, a.id);
            return (
              <tr key={a.id}>
                <td>
                  {href ? <a href={href}>{a.name}</a> : a.name}
                  {a.type === 'INTEGRATION' && a.registeredVia === 'OPERATOR_SEED' && <span className="note">Created by the operator seed; no registration record</span>}
                  {a.type === 'INTEGRATION' && a.agent && <span className="note">Authenticates {a.agent.name}</span>}
                </td>
                <td>{a.status}</td>
                <td>{a.version ? a.version : a.type === 'VENDOR' ? '' : <NotRecorded text={a.versionLabel} />}</td>
                <td><Owner item={a} /></td>
                <td>{a.unlinked ? <strong>Unlinked: no use case</strong> : a.useCases.length ? a.useCases.map((u) => <a key={u.id} href={`#/assets/usecases/${u.id}`}>{u.name}</a>).reduce<ReactNode[]>((acc, el, i) => (i ? [...acc, ', ', el] : [el]), []) : <span className="muted">not shown</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table></div>
      <p className="muted">{list.truncated ? `Showing ${list.items.length} of ${list.total} you may see.` : `${list.total} shown.`}</p>
    </>
  );
}
function AlertLine({ a }: { a: AlertDto }) {
  return (
    <li>
      <span className={`severity severity-${a.severity}`}>{a.severity}</span> <strong>{a.checkId}</strong> for {a.agent.name}: {a.checkName}. Observed {a.observedValue}
      {a.valueUnit ? ` ${a.valueUnit}` : ''} ({a.status}). First seen {formatTime(a.firstSeenAt)}, last seen {formatTime(a.lastSeenAt)}. Owner: {a.owner.unassigned ? `${a.owner.roleLabel} (unassigned)` : a.owner.person?.name}.
    </li>
  );
}
// --- Dashboard -------------------------------------------------------------------------------------------------------
export function DashboardBodyView({ d }: { d: DashboardBody }) {
  const inv = d.inventory;
  const counts: [string, number][] = [['Agents', inv.agents.total], ['Use cases', inv.useCases.total], ['Datasets', inv.datasets.total], ['Tools', inv.tools.total], ['Models', inv.models.total], ['Vendors', inv.vendors.total], ['Integrations', inv.integrations.total]];
  return (
    <>
      <p className="notice" role="note">{d.scopeNote}</p>
      <div className="grid" aria-label="Summary">
        {d.inventoryAvailable && counts.map(([label, n]) => <div className="tile" key={label}><h3>{label}</h3><div className="stat">{n}</div></div>)}
        <div className="tile"><h3>Pending approvals</h3><div className="stat">{d.pendingApprovals.total}</div></div>
        <div className="tile"><h3>Recorded policy denials</h3><div className="stat">{d.recordedDenials.total}</div></div>
        {d.alertsAvailable && <div className="tile"><h3>Active alerts</h3><div className="stat">{d.alerts.total}</div></div>}
      </div>
      <Section id="inv-h" title="Recorded Inventory">
        <p className="muted">{d.labels.inventory}</p>
        {!d.inventoryAvailable && <p className="muted">The inventory is not shown for your role. It is available to Administrators, Reviewers, Auditors and Accountable Owners of a use case.</p>}
        {d.inventoryAvailable && (
          <>
            <h3>Agents</h3>
            {inv.agents.total === 0 ? <p className="muted">No agents are registered for the use cases you can see.</p> : (
              <div className="table-scroll"><table aria-label="Agents">
                <thead><tr><th scope="col">Agent</th><th scope="col">Status</th><th scope="col">Version</th><th scope="col">Environment</th><th scope="col">Use case</th><th scope="col">Owner</th></tr></thead>
                <tbody>
                  {inv.agents.items.map((a) => (
                    <tr key={a.id}><td><a href={`#/agents/${a.id}`}>{a.name}</a></td><td>{a.status}</td><td>{a.version}</td><td>{a.environment}</td><td><a href={`#/assets/usecases/${a.useCase.id}`}>{a.useCase.name}</a></td><td>{a.owner ? a.owner.name : <NotRecorded text="Owner not recorded" />}</td></tr>
                  ))}
                </tbody>
              </table></div>
            )}
            <h3>Use cases</h3>
            <TierLegend />
            {inv.useCases.total === 0 ? <p className="muted">No use cases to show.</p> : (
              <div className="table-scroll"><table aria-label="Use cases">
                <thead><tr><th scope="col">Use case</th><th scope="col">Status</th><th scope="col">Risk tier</th><th scope="col">Accountable owners</th></tr></thead>
                <tbody>
                  {inv.useCases.items.map((u) => (
                    <tr key={u.id}>
                      <td><a href={`#/assets/usecases/${u.id}`}>{u.name}</a></td><td>{u.status}</td><td><TierBadge tier={u.riskTier} /></td>
                      <td>{u.owners.map((o) => <div key={o.role}>{o.roleLabel}: {o.person ? o.person.name : <NotRecorded text="unassigned" />}</div>)}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
            <h3>Datasets</h3><AssetTable caption="Datasets" list={inv.datasets} empty="No datasets to show." />
            <h3>Tools</h3><AssetTable caption="Tools" list={inv.tools} empty="No tools to show." />
            <h3>Models</h3><AssetTable caption="Models" list={inv.models} empty="No models to show." />
            <h3>Vendors</h3><AssetTable caption="Vendors" list={inv.vendors} empty="No vendors to show." />
            <h3>Integrations</h3><AssetTable caption="Integrations" list={inv.integrations} empty="No integrations to show." />
          </>
        )}
      </Section>
      <Section id="pend-h" title="Pending approvals">
        {d.pendingApprovals.items.length === 0 ? <p className="muted">No approval tasks are waiting for you to see.</p> : (
          <ul>{d.pendingApprovals.items.map((t) => <li key={t.taskId}>Waiting for the {t.requiredRoleLabel}; expires {formatTime(t.expiresAt)}. <a href={`#/requests/${t.requestId}`}>Timeline</a></li>)}</ul>
        )}
        <p><a href="#/approvals">Open the approval queue</a></p>
      </Section>
      <Section id="dec-h" title="Recent decisions">
        {d.recentDecisions.items.length === 0 ? <p className="muted">No decisions recorded yet.</p> : (
          <ul>
            {d.recentDecisions.items.map((x) => (
              <li key={x.decisionId}>
                <strong>{x.decision.replaceAll('_', ' ')}</strong> {x.reasonCode ? <code>{x.reasonCode}</code> : <span className="muted">no reason code</span>}: {x.explanation}{' '}
                <span className="muted">({x.agent}{x.resource ? `, ${x.resource}` : ''}, {formatTime(x.createdAt)})</span> <a href={`#/requests/${x.requestId}`}>Timeline</a>
                {x.next && <span className="note">Next required action: a decision by the {x.next.requiredRole.replaceAll('_', ' ').toLowerCase()} before {formatTime(x.next.expiresAt)}.</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section id="den-h" title={d.recordedDenials.title}>
        <p className="muted">{d.recordedDenials.note}</p>
        {d.recordedDenials.items.length === 0 ? <p className="muted">No denials are recorded for what you can see.</p> : (
          <ul>
            {d.recordedDenials.items.map((x) => (
              <li key={x.decisionId}>
                <code>{x.reasonCode ?? 'none'}</code> {x.explanation} <span className="muted">({x.agent.name}, {formatTime(x.createdAt)}; decision {x.decisionId.slice(-8)}, request {x.requestId.slice(-8)})</span>{' '}
                <a href={`#/requests/${x.requestId}`}>Timeline</a>
              </li>
            ))}
          </ul>
        )}
        <p className="muted">Showing up to 10 of {d.recordedDenials.total}. Alerts, from the monitoring checks, are listed separately below.</p>
      </Section>
      <Section id="alerts-h" title="Active alerts">
        {!d.alertsAvailable ? <p className="muted">Alerts are not shown for your role.</p> : d.alerts.items.length === 0 ? <p className="muted">{d.labels.emptyAlerts}</p> : <ul>{d.alerts.items.map((a) => <AlertLine key={a.id} a={a} />)}</ul>}
        {d.alertsAvailable && <p><a href="#/monitoring">Open monitoring</a></p>}
      </Section>
    </>
  );
}
// --- Agent detail ("Coven registry") and scope ("Circle of reach") ---------------------------------------------------------------
export function AgentView({ id }: { id: string }) {
  const { data, error } = useLoad(() => api.get<AgentDetail>(`/agents/${encodeURIComponent(id)}`), [id]);
  return (
    <section aria-labelledby="agent-h">
      <h1 id="agent-h"><Themed theme="Coven registry" plain="Agent detail" /></h1>
      {error && <ErrorNote text={error} />}
      {!data && !error && <Loading />}
      {data && <AgentBody d={data} />}
    </section>
  );
}
function AgentBody({ d }: { d: AgentDetail }) {
  const a = d.scope.agent;
  return (
    <>
      <h2>{a.name}</h2>
      <dl className="facts">
        <dt>Status</dt><dd>{a.status}</dd>
        <dt>Version</dt><dd>{a.version}</dd>
        <dt>Environment</dt><dd>{a.environment}</dd>
        <dt>Use case</dt><dd><a href={`#/assets/usecases/${a.useCase.id}`}>{a.useCase.name}</a></dd>
        <dt>Risk tier</dt><dd><TierBadge tier={a.riskTier} /></dd>
        <dt>Approved purpose</dt><dd>{d.approvedPurpose}</dd>
        <dt>Accountable owners</dt>
        <dd>{d.owners.length === 0 ? <NotRecorded text="No owners recorded" /> : d.owners.map((o) => <div key={o.person.id}>{o.person.name}: {o.roles.join(', ')}</div>)}{d.unassignedOwnerRoles.length > 0 && <div className="muted">Unassigned: {d.unassignedOwnerRoles.join(', ')}</div>}</dd>
      </dl>
      <TierLegend />
      <Section id="scope-h" title={<Themed theme="Circle of reach" plain="Scope" />}>
        <p className="muted">What this agent may reach, read under policy version {d.scope.policyVersion ?? 'unknown'}. Field names only; no data values.</p>
        {d.scope.permissions.length === 0 ? <p className="muted">No permissions are recorded for this agent.</p> : (
          <div className="table-scroll"><table aria-label="Permissions">
            <thead><tr><th scope="col">Resource</th><th scope="col">Operation</th><th scope="col">Fields</th><th scope="col">Purpose</th><th scope="col">Environment</th><th scope="col">Expires</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {d.scope.permissions.map((p) => (
                <tr key={p.id}><td>{p.resource} <span className="muted">({p.resourceType.toLowerCase()})</span></td><td>{p.operation}</td><td>{p.fields ? p.fields.join(', ') : 'not applicable'}</td><td>{p.purpose}</td><td>{p.environment}</td><td>{formatTime(p.validUntil)}</td><td>{p.status}</td></tr>
              ))}
            </tbody>
          </table></div>
        )}
      </Section>
      <Section id="hia-h" title="High-impact actions">
        {d.highImpactActions.length === 0 ? <p className="muted">None of this use case&apos;s tools is a high-impact action today.</p> : <ul>{d.highImpactActions.map((x) => <li key={x.tool}><code>{x.tool}</code> ({x.operation}): {x.reasons.join('; ')}</li>)}</ul>}
      </Section>
      <Section id="recent-h" title="Recent actions">
        {d.recentActions.length === 0 ? <p className="muted">No actions recorded for this agent that you can see.</p> : (
          <ul>{d.recentActions.map((r) => <li key={r.requestId}>{formatTime(r.createdAt)}: {r.resource ?? 'unknown resource'}, {r.decision ?? 'no decision'} ({r.status}){r.primaryReasonCode ? <> <code>{r.primaryReasonCode}</code></> : null} <a href={`#/requests/${r.requestId}`}>Timeline</a></li>)}</ul>
        )}
        <p><a href={`#/audit?agent_id=${a.id}`}>Open the audit trail for this agent</a></p>
      </Section>
      <Section id="agent-alerts-h" title="Active alerts">
        {d.alerts.length === 0 ? <p className="muted">No configured check has fired for this agent. This does not mean that no problems exist.</p> : <ul>{d.alerts.map((x) => <AlertLine key={x.id} a={x} />)}</ul>}
      </Section>
      <Section id="agent-int-h" title="Integrations">
        {d.integrations.length === 0 ? <p className="muted">No integration is registered for this agent.</p> : (
          <ul>{d.integrations.map((i) => <li key={i.id}>{i.name} ({i.status}). Version: {i.version ?? <NotRecorded text="Version not recorded" />}. Owner: {i.owner ?? <NotRecorded text="Owner not recorded" />}.</li>)}</ul>
        )}
      </Section>
    </>
  );
}
// --- Use case, dataset and tool detail (R3.6, R4.7, R5.8) -------------------------------------------------------------------------
export function AssetView({ kind, id }: { kind: string; id: string }) {
  const { data, error } = useLoad(() => api.get<AssetDetail>(`/assets/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`), [kind, id]);
  const title = kind === 'usecases' ? 'Use case detail' : kind === 'datasets' ? 'Dataset detail' : 'Tool detail';
  return (
    <section aria-labelledby="asset-h">
      <h1 id="asset-h">{title}</h1>
      {error && <ErrorNote text={error} />}
      {!data && !error && <Loading />}
      {data && (
        <>
          <h2>{data.name}</h2>
          {data.riskTier && <p>Risk tier: <TierBadge tier={data.riskTier} /></p>}
          {data.riskTier && <TierLegend />}
          <p className="muted">Policy version {data.policyVersion ?? 'unknown'}.</p>
          {data.owners && <dl className="facts">{data.owners.map((o) => <><dt key={`t${o.roleLabel}`}>{o.roleLabel}</dt><dd key={`d${o.roleLabel}`}>{o.person ? o.person.name : <NotRecorded text="unassigned" />}</dd></>)}</dl>}
          {data.linked && (['agents', 'datasets', 'tools', 'models', 'vendors', 'integrations'] as const).map((k) => (
            <Section key={k} id={`linked-${k}`} title={k[0]!.toUpperCase() + k.slice(1)}>
              {data.linked![k].length === 0 ? <p className="muted">None linked.</p> : <ul>{data.linked![k].map((x) => <li key={x.id}>{k === 'agents' ? <a href={`#/agents/${x.id}`}>{x.name}</a> : k === 'datasets' || k === 'tools' ? <a href={`#/assets/${k}/${x.id}`}>{x.name}</a> : x.name}</li>)}</ul>}
            </Section>
          ))}
          <Section id="holders-h" title={kind === 'usecases' ? 'Permissions held by this use case’s agents' : 'Agents that hold permissions'}>
            {data.holders.length === 0 ? <p className="muted">No agent you can see holds a permission here.</p> : (
              <div className="table-scroll"><table aria-label="Permission holders">
                <thead><tr><th scope="col">Agent</th><th scope="col">Purpose</th><th scope="col">Operation</th><th scope="col">Fields</th><th scope="col">Expires</th><th scope="col">Status</th></tr></thead>
                <tbody>{data.holders.map((h, i) => <tr key={i}><td><a href={`#/agents/${h.agent.id}`}>{h.agent.name}</a></td><td>{h.purpose}</td><td>{h.operation}</td><td>{h.fields ? h.fields.join(', ') : 'not applicable'}</td><td>{formatTime(h.validUntil)}</td><td>{h.status}</td></tr>)}</tbody>
              </table></div>
            )}
          </Section>
        </>
      )}
    </section>
  );
}
// --- Audit search (list view of the same events, R20.4) --------------------------------------------------------------------------
export function AuditView({ query }: { query: URLSearchParams }) {
  const [page, setPage] = useState<{ total: number; events: AuditSearchBody['events']; next: string | null; note: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = query.toString();
  const qs = (before?: string) => {
    const p = new URLSearchParams();
    for (const k of ['request_id', 'agent_id', 'action', 'decision', 'reason_code']) if (query.get(k)) p.set(k, query.get(k)!);
    p.set('limit', '25');
    if (before) p.set('before_seq', before);
    return p.toString();
  };
  useEffect(() => {
    let live = true;
    setError(null);
    setPage(null);
    api.get<AuditSearchBody>(`/audit?${qs()}`).then(
      (r) => live && setPage({ total: r.total, events: r.events, next: r.nextBeforeSeq, note: r.orderingNote }),
      (err) => live && setError(errorOf(err)),
    );
    return () => { live = false; };
  }, [key]);
  const older = async () => {
    if (!page?.next) return;
    setBusy(true);
    try {
      const r = await api.get<AuditSearchBody>(`/audit?${qs(page.next)}`);
      setPage({ ...page, events: [...page.events, ...r.events], next: r.nextBeforeSeq });
    } catch (err) {
      setError(errorOf(err));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const p = new URLSearchParams();
    for (const k of ['request_id', 'action', 'decision', 'reason_code']) {
      const v = String(f.get(k) ?? '').trim();
      if (v) p.set(k, v);
    }
    if (query.get('agent_id')) p.set('agent_id', query.get('agent_id')!);
    window.location.hash = `#/audit${p.toString() ? `?${p}` : ''}`;
  };
  return (
    <section aria-labelledby="audit-h" className="audit-page">
      <h1 id="audit-h"><Themed theme="Black ledger" plain="Audit search" /></h1>
      <section className="panel search-panel" aria-labelledby="audit-search-h">
        <h2 id="audit-search-h" className="search-panel-title"><Icon name="search" className="icon card-icon" />Search audit events</h2>
        <form className="gov-form form-grid" onSubmit={submit} aria-label="Audit search">
          <label>Request ID<input name="request_id" defaultValue={query.get('request_id') ?? ''} autoComplete="off" /></label>
          <label>Action<input name="action" placeholder="for example DISPATCH_RESERVED" defaultValue={query.get('action') ?? ''} autoComplete="off" /></label>
          <label>Decision<select name="decision" defaultValue={query.get('decision') ?? ''}><option value="">Any</option><option>ALLOW</option><option>DENY</option><option>REQUIRE_APPROVAL</option><option>UNKNOWN_OR_INCOMPLETE</option></select></label>
          <label>Reason code<input name="reason_code" defaultValue={query.get('reason_code') ?? ''} autoComplete="off" /></label>
          <button type="submit">Search</button>
        </form>
        {query.get('agent_id') && <p className="muted search-scope">Filtered to one agent. <a href="#/audit">Clear</a></p>}
      </section>
      <section className="audit-results" aria-labelledby="audit-results-h">
        <h2 id="audit-results-h">Results</h2>
        {error && <ErrorNote text={error} />}
        {!page && !error && <Loading />}
        {page && (
          <>
            <p className="results-count">Showing {page.events.length} of {page.total} matching events you may see.</p>
            <p className="results-note">{page.note}</p>
            {page.events.length === 0 ? <p className="empty-state">No events match.</p> : <AuditEventsTable events={page.events} />}
            {page.next && <button type="button" className="secondary" disabled={busy} onClick={() => void older()}>Load older events</button>}
          </>
        )}
      </section>
    </section>
  );
}
/** A technical name shown in full, with a line-break opportunity after each underscore (<wbr> adds no character: the text reads and copies unchanged). */
export const Breakable = ({ text }: { text: string }) => <>{text.split('_').map((part, i, all) => (i < all.length - 1 ? <span key={i}>{part}_<wbr /></span> : <span key={i}>{part}</span>))}</>;
const DECISION_TONE: Readonly<Record<string, Tone>> = { ALLOW: 'good', DENY: 'bad', REQUIRE_APPROVAL: 'warn' };
/** A recorded decision as a text badge (the text carries the meaning; colour only reinforces it). No decision: neutral text, never a badge. */
export const DecisionBadge = ({ decision }: { decision: string | null }) =>
  decision ? <span className={`badge badge-${DECISION_TONE[decision] ?? 'neutral'}`}>{decision}</span> : <span className="muted">None</span>;
/**
 * The audit events as a table, in the order the server returned them (sequence-number allocation order): the real sequence number, never a second list ordinal. Every value is shown
 * in full (event names, reason codes and actor IDs wrap instead of being cut), and each row keeps its "Timeline" link. Wide tables scroll inside their own container.
 */
export function AuditEventsTable({ events }: { events: AuditSearchBody['events'] }) {
  return (
    <div className="table-scroll">
      <table className="audit-table" aria-label="Audit events">
        <thead>
          <tr><th scope="col">Sequence</th><th scope="col">Time</th><th scope="col">Event</th><th scope="col">Actor</th><th scope="col">Decision</th><th scope="col">Reason code</th><th scope="col">Timeline</th></tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.eventId}>
              <td className="audit-seq">{e.seq}</td>
              <td className="audit-time"><time dateTime={e.ts}>{formatTime(e.ts)}</time></td>
              <td className="audit-action"><Breakable text={e.action} /></td>
              <td className="audit-actor"><span className="actor-type">{e.actorType.charAt(0) + e.actorType.slice(1).toLowerCase()}</span><span className="actor-id">{e.actorId}</span></td>
              <td><DecisionBadge decision={e.decision} /></td>
              <td className="audit-reason">{e.reasonCode ? <code><Breakable text={e.reasonCode} /></code> : <span className="muted">None</span>}</td>
              <td>{e.requestId ? <a href={`#/requests/${e.requestId}`}>Timeline</a> : <span className="muted">None</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
// --- Limitations (R25.4) ---------------------------------------------------------------------------------------------------------
// Both pages share one layout (Limitations.tsx): an introduction, then the statements in topic cards with their full text and source.
export function LimitationsView() {
  const { data, error } = useLoad(() => api.get<LimitationsBody>('/limitations'));
  return (
    <section aria-labelledby="lim-h" className="lim-page">
      <h1 id="lim-h">Limitations</h1>
      <LimitationsIntro />
      {error && <ErrorNote text={error} />}
      {!data && !error && <Loading />}
      {data && (
        <>
          <LiveExceptionNotices notices={data.dataDerived} />
          <LimitationGroups items={data.items} />
        </>
      )}
    </section>
  );
}
/**
 * The public Limitations page for a signed-out visitor: the same static list (LIMITATIONS, imported from @pgg/core/read-model, the one browser-safe source the server also uses), with no API call.
 * The data-derived exception notice that the server adds from the live environment needs a session, so it is not shown here, and the page says so.
 */
export function PublicLimitationsView() {
  return (
    <section aria-labelledby="lim-h" className="lim-page">
      <h1 id="lim-h">Limitations</h1>
      <LimitationsIntro publicView />
      <LimitationGroups items={LIMITATIONS} />
    </section>
  );
}
