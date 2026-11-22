import { useState, type FormEvent } from 'react';
import { api } from './api';
import { errorText, formatTime } from './text';
import { ErrorNote, Loading, Themed, useLoad } from './Views';
import type { AlertDto, MonitoringBody, MonitoringConfig } from './views-types';
// The Monitoring view, "Watchtower" (task 22.2, R18, R27.8). It shows what each check looks at, with its threshold, window and the limitation, whether it was actually evaluated, the Alerts, and
// (for an Administrator) the form for the thresholds, synthetic costs and prohibited phrases. Every control only SENDS a request; the server decides, per request, from the current account. Showing
// a control is never authority, and an Alert or a recommendation never changes anything by itself.
const STATUSES = ['ACKNOWLEDGED', 'INVESTIGATING', 'RESOLVED', 'FALSE_POSITIVE'] as const;
const LABEL: Record<string, string> = { ACKNOWLEDGED: 'Acknowledged', INVESTIGATING: 'Investigating', RESOLVED: 'Resolved', FALSE_POSITIVE: 'False positive' };
const STATUS_TEXT = (s: string) => (s === 'OPEN' ? 'Open' : LABEL[s] ?? s);
type Msg = { kind: 'ok' | 'error'; text: string } | null;
function describe(err: unknown): Msg {
  const e = err as { code?: string; status?: number; body?: Record<string, unknown> | null };
  const b = e?.body ?? {};
  const details = Array.isArray(b.details) ? ` ${(b.details as { field: string; message: string }[]).map((d) => `${d.field}: ${d.message}`).join('; ')}` : '';
  const text = typeof b.explanation === 'string' ? b.explanation : `${errorText(e?.code ?? '', e?.status ?? -1)}${details}`;
  return { kind: 'error', text };
}
const Note = ({ msg }: { msg: Msg }) => (msg ? <p role={msg.kind === 'error' ? 'alert' : 'status'} className={msg.kind === 'error' ? 'error' : 'muted'}>{msg.text}</p> : null);
function AlertCard({ a, roles, reload }: { a: AlertDto; roles: string[]; reload: () => Promise<void> }) {
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const canStatus = roles.includes('Reviewer') || roles.includes('Administrator');
  const canSuspend = roles.includes('Administrator') || roles.includes('Security Owner');
  const canRequest = ['Business Owner', 'Data Owner', 'Legal Owner'].some((r) => roles.includes(r));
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
  const setStatus = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(() => api.post(`/alerts/${a.id}/status`, { status: String(f.get('status')), ...(String(f.get('reason') ?? '').trim() ? { reason: String(f.get('reason')).trim() } : {}) }), 'The status was recorded.');
  };
  const suspend = (e: FormEvent<HTMLFormElement>, request: boolean) => {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget).get('reason') ?? '').trim();
    void run(
      () => api.govPost(request ? 'suspension-requests' : 'suspensions', { target_type: 'AGENT', agent_id: a.agent.id, reason }),
      request ? 'The Suspension Request was submitted. It has no effect until an authorized person applies it.' : 'The agent was suspended by your decision.',
    );
  };
  const h = `alert-${a.id}`;
  return (
    <article className="alert-card" aria-labelledby={h}>
      <h3 id={h}><span className={`severity severity-${a.severity}`}>{a.severity}</span> {a.checkId}: {a.checkName}</h3>
      <dl className="facts">
        <dt>Status</dt><dd>{STATUS_TEXT(a.status)}</dd>
        <dt>Agent</dt><dd><a href={`#/agents/${a.agent.id}`}>{a.agent.name}</a> ({a.useCase.name})</dd>
        <dt>Observed</dt><dd>{a.observedValue}{a.valueUnit ? ` ${a.valueUnit}` : ''} (first observed {a.firstObservedValue}){a.valueLabel && <span className="note">{a.valueLabel}</span>}</dd>
        <dt>Threshold applied</dt><dd><code>{JSON.stringify(a.threshold)}</code>, configuration version {a.configVersion}{a.lastConfigVersion !== a.configVersion ? ` (latest match under version ${a.lastConfigVersion})` : ''}</dd>
        <dt>Owner</dt><dd>{a.owner.unassigned ? <span className="not-recorded">{a.owner.roleLabel}: unassigned</span> : <>{a.owner.person?.name} ({a.owner.roleLabel})</>}</dd>
        <dt>First seen</dt><dd>{formatTime(a.firstSeenAt)}</dd>
        <dt>Last seen</dt><dd>{formatTime(a.lastSeenAt)}</dd>
        <dt>Evidence</dt>
        <dd>
          {a.evidenceCount} items.{' '}
          {a.evidence.length > 0 && <ul>{a.evidence.slice(0, 5).map((e) => <li key={`${e.sourceType}${e.sourceId}`}>{e.sourceType.replaceAll("_", " ").toLowerCase()} {e.sourceId.slice(-8)}{e.requestId && <> <a href={`#/requests/${e.requestId}`}>Timeline</a></>}</li>)}</ul>}
        </dd>
      </dl>
      <p><strong>Recommended action.</strong> {a.recommendation}</p>
      {a.statusChangedBy && <p className="muted">Status last set by {a.statusChangedBy}{a.statusChangedAt ? ` at ${formatTime(a.statusChangedAt)}` : ''}.</p>}
      {!a.closed && a.recommendedAction === 'SUSPEND_AGENT' && (canSuspend || canRequest) && (
        <form className="inline-form" onSubmit={(e) => suspend(e, !canSuspend)} aria-label={`Suspension for ${a.agent.name}`}>
          <label>Reason<input name="reason" required maxLength={500} /></label>
          <button type="submit" disabled={busy}>{canSuspend ? `Suspend ${a.agent.name}` : 'Submit a Suspension Request'}</button>
        </form>
      )}
      {!a.closed && a.recommendedAction === 'SUSPEND_AGENT' && !canSuspend && !canRequest && <p className="muted">Only an Administrator or an Accountable Owner can act on this recommendation.</p>}
      {canStatus && !a.closed && (
        <form className="inline-form" onSubmit={setStatus} aria-label={`Status of ${a.checkId}`}>
          <label>Set status<select name="status" defaultValue="ACKNOWLEDGED">{STATUSES.map((s) => <option key={s} value={s}>{LABEL[s]}</option>)}</select></label>
          <label>Note (optional)<input name="reason" maxLength={500} /></label>
          <button type="submit" className="secondary" disabled={busy}>Save status</button>
        </form>
      )}
      {!canStatus && <p className="muted">You can see this Alert. Only a Reviewer or an Administrator can change its status.</p>}
      <Note msg={msg} />
    </article>
  );
}
const FIELDS: { path: [string, string]; label: string; step?: string }[] = [
  { path: ['MON-REPEATED-DENIAL', 'threshold'], label: 'Repeated denials: denials needed' },
  { path: ['MON-REPEATED-DENIAL', 'window_minutes'], label: 'Repeated denials: window (minutes)' },
  { path: ['MON-DATA-VOLUME', 'threshold'], label: 'Data volume: records' },
  { path: ['MON-DATA-VOLUME', 'window_minutes'], label: 'Data volume: window (minutes)' },
  { path: ['MON-TOOL-USAGE', 'threshold'], label: 'Tool usage: attempts' },
  { path: ['MON-TOOL-USAGE', 'window_minutes'], label: 'Tool usage: window (minutes)' },
  { path: ['MON-COST', 'threshold_units'], label: 'Cost: simulation units per UTC day', step: '0.01' },
  { path: ['MON-OUTPUT-CHECK', 'min_length'], label: 'Draft check: minimum length' },
  { path: ['MON-OUTPUT-CHECK', 'max_length'], label: 'Draft check: maximum length' },
  { path: ['MON-OUTPUT-DRIFT', 'min_drafts'], label: 'Draft failures: drafts needed first' },
  { path: ['MON-OUTPUT-DRIFT', 'recent_drafts'], label: 'Draft failures: most recent drafts' },
  { path: ['MON-OUTPUT-DRIFT', 'failing_percent'], label: 'Draft failures: percent failing', step: '0.1' },
];
function ConfigForm({ d, reload }: { d: MonitoringBody; reload: () => Promise<void> }) {
  const cfg = d.editable!.config;
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const next = structuredClone(cfg) as MonitoringConfig;
    for (const fld of FIELDS) (next.checks[fld.path[0]] as Record<string, unknown>)[fld.path[1]] = Number(f.get(fld.path.join('.')));
    next.costs.model_invocation = Number(f.get('costs.model_invocation'));
    next.costs.tool_invocation = Number(f.get('costs.tool_invocation'));
    const phrases = String(f.get('phrases') ?? '').split('\n').map((p) => p.trim()).filter(Boolean);
    const body: Record<string, unknown> = { reason: String(f.get('reason') ?? '').trim() };
    if (JSON.stringify(next) !== JSON.stringify(cfg)) body.config = { base_version: d.configVersion, value: next };
    if (JSON.stringify(phrases.map((p) => p.toLowerCase())) !== JSON.stringify(d.phrases.entries)) body.phrases = { base_version: d.phrases.version, value: phrases };
    if (!body.config && !body.phrases) {
      setMsg({ kind: 'error', text: 'Nothing changed. Edit a value or the phrase list first.' });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await api.post('/monitoring/config', body);
      setMsg({ kind: 'ok', text: 'Saved as a new version. Existing alerts keep the version they recorded, and no decision, approval or permission was changed.' });
      await reload();
    } catch (err) {
      setMsg(describe(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="view-section card" aria-labelledby="cfg-h">
      <h2 id="cfg-h">Monitoring configuration</h2>
      <p className="muted">Configuration version {d.configVersion}; prohibited-phrase list {d.phrases.versionId}. A change makes a new numbered version and an audit record. It changes no decision, approval or permission, and no earlier alert, draft check or cost.</p>
      <form className="gov-form form-grid" onSubmit={(e) => void submit(e)} aria-label="Monitoring configuration">
        {FIELDS.map((fld) => (
          <label key={fld.path.join('.')}>{fld.label}<input type="number" name={fld.path.join('.')} step={fld.step ?? '1'} min="0" defaultValue={String((cfg.checks[fld.path[0]] as Record<string, unknown>)[fld.path[1]])} required /></label>
        ))}
        <label>Price of one model invocation (simulation units, not money)<input type="number" name="costs.model_invocation" step="0.01" min="0" defaultValue={String(cfg.costs.model_invocation)} required /></label>
        <label>Price of one tool invocation (simulation units, not money)<input type="number" name="costs.tool_invocation" step="0.01" min="0" defaultValue={String(cfg.costs.tool_invocation)} required /></label>
        <label className="field-wide">Prohibited phrases, one per line (case-insensitive literal match)<textarea name="phrases" rows={5} defaultValue={d.phrases.entries.join('\n')} /></label>
        <label className="field-wide">Reason<input name="reason" required maxLength={500} /></label>
        <button type="submit" disabled={busy}>Save configuration</button>
      </form>
      <Note msg={msg} />
    </section>
  );
}
export function Monitoring({ roles }: { roles: string[] }) {
  const { data, error, reload } = useLoad(() => api.get<MonitoringBody>('/monitoring'));
  return (
    <section aria-labelledby="mon-h">
      <h1 id="mon-h"><Themed theme="Watchtower" plain="Monitoring" /></h1>
      {error && <ErrorNote text={error} />}
      {!data && !error && <Loading />}
      {data && (
        <>
          <p className={data.monitor.running ? 'muted' : 'error'} role="status">{data.monitor.note}</p>
          {data.monitor.gap && <p className="notice" role="note">Monitoring did not run from {formatTime(data.monitor.gap.from)} to {formatTime(data.monitor.gap.to)}. Events in that period were not evaluated.</p>}
          <p>{data.labels.limitation}</p>
          <p className="muted">{data.labels.cost}. Every threshold marked as a demonstration default is a default, not a recommendation.</p>
          <section className="view-section" aria-labelledby="checks-h">
            <h2 id="checks-h">Monitoring checks</h2>
            <div className="table-scroll"><table aria-label="Monitoring checks">
              <thead><tr><th scope="col">Check</th><th scope="col">Inputs</th><th scope="col">Threshold</th><th scope="col">Window</th><th scope="col">Severity</th><th scope="col">Evaluated?</th></tr></thead>
              <tbody>
                {data.checks.map((c) => (
                  <tr key={c.id}>
                    <td><code>{c.id}</code><span className="note">{c.name}</span></td>
                    <td>{c.inputs}{c.note && <span className="note">{c.note}</span>}</td>
                    <td>{c.threshold}</td><td>{c.window}</td><td>{c.severity}</td>
                    <td>
                      {c.evaluation.status === 'EVALUATED' ? <strong>Evaluated</strong> : <strong className="error">Not evaluated</strong>}
                      {c.evaluation.reason && <span className="note">Reason: {c.evaluation.reason}</span>}
                      {c.evaluation.lastEvaluatedAt && <span className="note">Last evaluated {formatTime(c.evaluation.lastEvaluatedAt)}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
            <p className="muted">{data.labels.phraseCheck}</p>
          </section>
          <section className="view-section" aria-labelledby="mon-alerts-h">
            <h2 id="mon-alerts-h">Alerts</h2>
            {data.alerts.items.length === 0 ? <p>{data.labels.emptyAlerts}</p> : data.alerts.items.map((a) => <AlertCard key={a.id} a={a} roles={roles} reload={reload} />)}
          </section>
          {data.editable && <ConfigForm d={data} reload={reload} />}
          <p className="muted">Recorded policy denials are listed on the <a href="#/dashboard">dashboard</a>, separately from Alerts.</p>
          <p className="muted">Phrase list in use: {data.phrases.versionId}, {data.phrases.count} phrases.</p>
        </>
      )}
    </section>
  );
}
