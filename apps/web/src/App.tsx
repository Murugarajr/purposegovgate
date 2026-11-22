import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, setCsrfToken, setMaintenanceListener, setUnauthenticatedListener, type OutboxEntry, type QueueTask, type ReleaseBody, type RequestSummary, type SessionBody, type Timeline, type Turn } from './api';
import { Governance } from './Governance';
import { Monitoring } from './Monitoring';
import { Dashboard } from './Dashboard';
import { DEMO_HREF, DemoEntryContext } from './DemoEntry';
import { About, Contact } from './Platform';
import { PublicLanding } from './Public';
import { AppShell, PublicShell } from './Shell';
import { SignInDialog, SignInPage } from './SignIn';
import { AgentView, AssetView, AuditView, LimitationsView, PublicLimitationsView, Themed } from './Views';
import { TierBadge, TierLegend } from './Tier';
import { decisionLabel, decisionTone, errorText, eventText, formatTime } from './text';

function useHash(): string {
  const [hash, setHash] = useState(window.location.hash || '#/');
  useEffect(() => {
    const on = () => setHash(window.location.hash || '#/');
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}

const OPEN_STATUSES = ['AWAITING_APPROVAL', 'AUTHORIZED', 'BLOCKED_PENDING_REVIEW'];
/** Display-only (D6): the server derived it from the stored expiry time and ITS clock. It sits beside the recorded status and never replaces it. */
function ExpiryNote({ expiry, status }: { expiry?: { kind: string; reached: boolean } | null; status: string }) {
  if (!expiry?.reached || !OPEN_STATUSES.includes(status)) return null;
  return (
    <>
      <span className="note">Expiry time reached; recording pending</span>
      <span className="recorded">Recorded status: {status}</span>
    </>
  );
}
const errorMessage = (e: unknown) => (e instanceof ApiError ? errorText(e.code, e.status) : errorText('', -1));

function Badge({ decision, status }: { decision: string | null; status: string }) {
  return <span className={`badge badge-${decisionTone(decision, status)}`}>{decisionLabel(decision, status)}</span>;
}

// --- Signed-out pages ------------------------------------------------------------------------------------------------
// The addresses a signed-out visitor may browse: the landing page and the static information pages. Nothing on them calls a data API. Every other address needs a session: without one it shows
// the standalone sign-in form AT THAT ADDRESS, so signing in returns to it, and the server still checks the session (and the role) on every call that page makes.
const PUBLIC_ROUTES = new Set(['', '/', '/about', '/contact', '/limitations']);
/** The public frame with the sign-in dialog. The demo entry points open the dialog (they never navigate while signed out); a successful sign-in there goes to the Demo console. */
function PublicApp({ route, onSignedIn }: { route: string; onSignedIn: (s: SessionBody) => void }) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const openDialog = useCallback((el: HTMLElement) => {
    opener.current = el;
    setDialogOpen(true);
  }, []);
  return (
    <DemoEntryContext.Provider value={openDialog}>
      <a className="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to main content</a>
      <PublicShell route={route}>
        {route === '/about' ? <About /> : route === '/contact' ? <Contact roles={[]} /> : route === '/limitations' ? <PublicLimitationsView /> : <PublicLanding />}
      </PublicShell>
      <SignInDialog open={dialogOpen} opener={opener} onDismiss={() => setDialogOpen(false)} onSession={onSignedIn} />
    </DemoEntryContext.Provider>
  );
}
// --- Demo console ----------------------------------------------------------------------------------------------------
interface ChatLine {
  id: number;
  from: 'you' | 'agent';
  text: string;
  turn?: Turn;
}
const EXAMPLES = ['Answer ticket TCK-1042', 'Draft a reply for TCK-1042', 'Publish the draft', 'Look up the HR record for EMP-001', 'New refund £12.50 for TCK-1042', 'Check my refund'];
const HOSTED_LABEL: Record<string, string> = {
  in_flight: 'in flight (outcome not yet known)',
  completed_pending_release: 'completed, pending release',
  released: 'released',
  failed: 'failed',
  outcome_unknown: 'outcome unknown (never sent again)',
  withheld: 'withheld',
};
/**
 * The Requester's own draft preview (R23.6, R18.22). The text comes from an Output Release Request, so it is rechecked by the server every time it
 * is shown, and it is rendered as PLAIN TEXT: model output is never interpreted as markup. The label appears only on this customer-facing preview.
 */
function DraftPreview({ requestId }: { requestId: string }) {
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'done'; body: ReleaseBody }>({ kind: 'loading' });
  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'done', body: await api.releaseDraft(requestId) });
    } catch (err) {
      setState({ kind: 'error', text: errorMessage(err) });
    }
  }, [requestId]);
  useEffect(() => { void load(); }, [load]);
  return (
    <div className="draft-preview card" role="region" aria-label="Draft preview">
      {state.kind === 'loading' && <p role="status" className="muted">Fetching the stored draft…</p>}
      {state.kind === 'error' && <p role="alert" className="error">{state.text}</p>}
      {state.kind === 'done' && state.body.output && (
        <>
          <p className="draft-label"><strong>AI-generated draft. Requires human review before sending.</strong></p>
          <pre className="draft-text">{state.body.output.text}</pre>
          <p className="meta muted">Output returned in this response. Digest <code>{state.body.output.sha256.slice(0, 12)}</code>. Showing it again returns the same stored text; the model is not called again.</p>
        </>
      )}
      {state.kind === 'done' && !state.body.output && (
        <p role="status">
          No draft text is shown: {state.body.explanation}
          {state.body.primary_reason_code && <> <code>{state.body.primary_reason_code}</code></>}
        </p>
      )}
      <button type="button" className="secondary" onClick={() => void load()}>Show again</button>
    </div>
  );
}
function Outbox() {
  const [data, setData] = useState<{ label: string; entries: OutboxEntry[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await api.outbox());
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return (
    <section aria-labelledby="outbox-h">
      <h1 id="outbox-h">Demonstration outbox</h1>
      <p className="muted">{data?.label ?? 'Synthetic demonstration messages. Nothing here was sent or delivered to anyone.'}</p>
      <button type="button" className="secondary" onClick={() => void load()}>Refresh</button>
      {error && <p role="alert" className="error">{error}</p>}
      {data && data.entries.length === 0 && <p className="muted">The outbox is empty.</p>}
      {data && data.entries.length > 0 && (
        <ul className="outbox" aria-label="Outbox entries">
          {data.entries.map((e) => (
            <li key={e.id} className="card">
              <p className="meta"><strong>Synthetic demonstration message, not delivered.</strong> {formatTime(e.createdAt)} <a href={`#/requests/${e.requestId}`}>View audit timeline</a></p>
              <pre className="draft-text">{e.body}</pre>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Records({ records }: { records: Record<string, unknown>[] }) {
  if (records.length === 0) return <p className="muted">No records.</p>;
  const cols = Object.keys(records[0]!);
  return (
    <div className="table-scroll"><table className="records" aria-label="Records returned">
      <thead><tr>{cols.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
      <tbody>
        {records.map((r, i) => (
          <tr key={i}>{cols.map((c) => <td key={c}>{String(r[c] ?? '')}</td>)}</tr>
        ))}
      </tbody>
    </table></div>
  );
}

function Console() {
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  const send = async (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    setError(null);
    setLines((l) => [...l, { id: l.length, from: 'you', text: t }]);
    setMessage('');
    try {
      const { turn } = await api.chat(t);
      setLines((l) => [...l, { id: l.length, from: 'agent', text: turn.reply, turn }]);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="console-h">
      <h1 id="console-h">Demo console</h1>
      <p className="muted">
        You talk to <strong>SupportRefundAgent v1.0</strong>. The agent itself is scripted and local and calls no model. A drafted reply is a governed Hosted Model Operation made by the governance server, once per request. Every action goes through the governance gate.
      </p>
      <div className="examples" role="group" aria-label="Example messages">
        {EXAMPLES.map((ex) => (
          <button key={ex} type="button" className="secondary" disabled={busy} onClick={() => void send(ex)}>{ex}</button>
        ))}
      </div>
      <ol className="chat" aria-live="polite" aria-label="Conversation">
        {lines.length === 0 && <li className="muted">No messages yet. Try an example above.</li>}
        {lines.map((l) => (
          <li key={l.id} className={`line line-${l.from}`}>
            <span className="who">{l.from === 'you' ? 'You' : 'Agent'}</span>
            <p>{l.text}</p>
            {l.turn?.action && (
              <p className="meta">
                <Badge decision={l.turn.action.decision} status={l.turn.action.status} />{' '}
                {l.turn.action.primaryReasonCode && <code>{l.turn.action.primaryReasonCode}</code>}{' '}
                <a href={`#/requests/${l.turn.action.requestId}`}>View audit timeline</a>
              </p>
            )}
            {l.turn?.records && <Records records={l.turn.records} />}
            {l.turn?.draft && <DraftPreview requestId={l.turn.draft.requestId} />}
            {l.turn?.receipt && (
              <dl className="facts receipt" aria-label="Operation receipt">
                {Object.entries(l.turn.receipt).map(([k, v]) => (
                  <div key={k} className="receipt-row"><dt>{k}</dt><dd>{String(v)}</dd></div>
                ))}
              </dl>
            )}
          </li>
        ))}
        {busy && <li className="muted" role="status">Waiting for the agent…</li>}
      </ol>
      {error && <p role="alert" className="error">{error}</p>}
      <form className="chat-form" onSubmit={(e) => { e.preventDefault(); void send(message); }}>
        <label htmlFor="message">Message</label>
        <input id="message" value={message} maxLength={500} onChange={(e) => setMessage(e.target.value)} autoComplete="off" />
        <button type="submit" disabled={busy || message.trim() === ''}>Send</button>
      </form>
    </section>
  );
}

// --- Approval queue ----------------------------------------------------------------------------------------------------
function TaskCard({ task, onDone }: { task: QueueTask; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const decide = async (decision: 'APPROVE' | 'REJECT') => {
    setBusy(true);
    setError(null);
    try {
      await api.decide(task.taskId, decision, task.requestDigest, comment.trim() || undefined);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <li className="task" aria-label={`Approval task for ${task.resource}`}>
      <h3>{task.action}</h3>
      <dl className="facts">
        <dt>Agent</dt><dd>{task.agent}</dd>
        <dt>Resource</dt><dd>{task.resource}</dd>
        <dt>Requester</dt><dd>{task.requester}</dd>
        <dt>Requested</dt><dd>{formatTime(task.requestedAt)}</dd>
        <dt>Expires</dt><dd>{formatTime(task.expiresAt)}</dd>
        <dt>Risk tier</dt><dd><TierBadge tier={task.riskTier} /></dd>
        <dt>Required approver</dt><dd>{task.requiredRole}</dd>
        <dt>Policy version</dt><dd>{task.policyVersion ?? 'none'}</dd>
        <dt>Request digest</dt><dd><code>{task.requestDigest.slice(0, 16)}…</code></dd>
      </dl>
      <div className="table-scroll"><table className="records" aria-label="Request parameters">
        <thead><tr><th scope="col">Parameter</th><th scope="col">Value</th><th scope="col">Classification</th></tr></thead>
        <tbody>
          {task.parameters.map((p) => (
            <tr key={p.field}><td>{p.field}</td><td>{p.value ?? 'not displayed'}</td><td>{p.classification}</td></tr>
          ))}
        </tbody>
      </table></div>
      {task.canDecide ? (
        <div className="decision">
          <label htmlFor={`c-${task.taskId}`}>Comment (optional, not stored in evidence)</label>
          <input id={`c-${task.taskId}`} value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} autoComplete="off" />
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => void decide('APPROVE')}>Approve</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => void decide('REJECT')}>Reject</button>
          </div>
        </div>
      ) : (
        <p className="meta" role="note">
          {task.reason === 'REQUESTER_CANNOT_APPROVE'
            ? 'This is your own request. A different eligible approver is required, so there are no approve or reject controls here.'
            : 'There is no eligible approver other than the requester, so this task cannot be decided and will expire.'}
        </p>
      )}
      {error && <p role="alert" className="error">{error}</p>}
    </li>
  );
}

function ApprovalQueue() {
  const [tasks, setTasks] = useState<QueueTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const load = useCallback(async () => {
    setError(null);
    try {
      setTasks((await api.approvalTasks()).tasks);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const groups = new Map<string, QueueTask[]>();
  for (const t of tasks ?? []) {
    const k = `${t.requiredRole} · ${t.riskTier} risk`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  return (
    <section aria-labelledby="aq-h">
      <h1 id="aq-h"><Themed theme="Threshold" plain="Approval queue" /></h1>
      <p className="muted">Tasks you can decide, and your own requests waiting for someone else. Parameters you may not see are not displayed.</p>
      <TierLegend />
      <button type="button" className="secondary" onClick={() => void load()}>Refresh</button>
      {done && <p role="status" className="ok">Decision recorded.</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {tasks === null && !error && <p role="status" className="muted">Loading…</p>}
      {tasks?.length === 0 && <p className="muted">No approval tasks waiting for you.</p>}
      {[...groups.entries()].map(([group, list]) => (
        <section key={group} aria-label={group}>
          <h2>{group}</h2>
          <ul className="tasks">{list.map((t) => <TaskCard key={t.taskId} task={t} onDone={() => { setDone(true); void load(); }} />)}</ul>
        </section>
      ))}
    </section>
  );
}

// --- Requests list ---------------------------------------------------------------------------------------------------
/** The most GET /requests returns, newest first. That route has no total, search or filter, so this view offers none: filtering these rows would pretend to filter the whole ledger. */
const REQUEST_LIST_LIMIT = 50;
export function RequestsTable({ rows }: { rows: RequestSummary[] }) {
  return (
    <div className="table-scroll">
      <table className="request-rows" aria-label="Action requests">
        <thead>
          <tr><th scope="col">Outcome</th><th scope="col">Resource</th><th scope="col">Reason code</th><th scope="col">Requester</th><th scope="col">When</th><th scope="col"><span className="sr-only">Timeline</span></th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="req-outcome"><Badge decision={r.decision} status={r.status} /><ExpiryNote expiry={r.expiry} status={r.status} />{r.hostedState && <span className="muted"> ({HOSTED_LABEL[r.hostedState] ?? r.hostedState})</span>}</td>
              <td className="req-resource">{r.resourceName ?? r.actionType}</td>
              <td className="req-code">{r.primaryReasonCode ? <code>{r.primaryReasonCode}</code> : <span className="muted">none</span>}</td>
              <td className="req-requester">{r.requester ?? 'unknown'}</td>
              <td className="req-when">{formatTime(r.createdAt)}</td>
              <td className="req-go"><a href={`#/requests/${r.id}`}>Timeline<span aria-hidden="true"> →</span></a></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function Requests() {
  const [rows, setRows] = useState<RequestSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setRows((await api.requests()).requests);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return (
    <section aria-labelledby="req-h">
      <div className="page-head">
        <div>
          <p className="page-eyebrow">Evidence · <Themed theme="Black ledger" plain="Audit trail" /></p>
          <h1 id="req-h">Requests</h1>
          <p className="page-desc">The newest requests you may see, each with the decision recorded for it. Open a Timeline to read its audit events.</p>
        </div>
        <div className="page-tools">
          {rows && <span className="page-count">{rows.length} shown</span>}
          <button type="button" className="secondary" onClick={() => void load()}>Refresh</button>
        </div>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {rows === null && !error && <p role="status" className="muted">Loading…</p>}
      {rows?.length === 0 && <p className="muted">No requests yet. Use the demo console to create one.</p>}
      {rows && rows.length > 0 && <RequestsTable rows={rows} />}
      {rows && rows.length >= REQUEST_LIST_LIMIT && <p className="muted">Showing the newest {REQUEST_LIST_LIMIT}, the most this list returns. Older requests are not listed here; Audit search reaches the older audit events.</p>}
    </section>
  );
}

// --- Audit timeline --------------------------------------------------------------------------------------------------
function TimelineView({ id, canExport }: { id: string; canExport: boolean }) {
  const [data, setData] = useState<Timeline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const exportBundle = async () => {
    setExported(null);
    try {
      const bundle = await api.exportEvidence(id);
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `evidence-bundle-${id}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setExported(String(bundle.schema_version));
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    api.timeline(id).then((t) => live && setData(t), (e) => live && setError(errorMessage(e)));
    return () => { live = false; };
  }, [id]);
  return (
    <section aria-labelledby="tl-h">
      <p><a href="#/requests">← All requests</a></p>
      <h1 id="tl-h"><Themed theme="Black ledger" plain="Audit timeline" /></h1>
      {error && <p role="alert" className="error">{error}</p>}
      {!data && !error && <p role="status" className="muted">Loading…</p>}
      {data && (
        <>
          <p>
            <Badge decision={data.request.decision} status={data.request.status} />{' '}
            <ExpiryNote expiry={data.request.expiry} status={data.request.status} />
            {data.request.primaryReasonCode && <code>{data.request.primaryReasonCode}</code>}
          </p>
          <dl className="facts">
            <dt>Resource</dt><dd>{data.request.resourceName ?? data.request.actionType}</dd>
            <dt>Requester</dt><dd>{data.request.requester ?? 'unknown'}</dd>
            <dt>Policy version</dt><dd>{data.request.policyVersion ?? 'none'}</dd>
          </dl>
          {canExport && (
            <p>
              <button type="button" className="secondary" onClick={() => void exportBundle()}>Export evidence bundle</button>
              {exported && <span role="status" className="ok"> Exported ({exported}). It is recorded in the audit trail.</span>}
            </p>
          )}
          <p className="muted">{data.orderingNote}</p>
          <ol className="timeline" aria-label="Audit events">
            {data.events.map((e) => (
              <li key={e.seq}>
                <p className="event-title"><strong>{eventText(e.action)}</strong></p>
                <p className="meta">
                  <span>#{e.seq}</span> <span>{formatTime(e.ts)}</span> <span>{e.actorType.toLowerCase()}: {e.actorId}</span>
                </p>
                <p className="meta">
                  <code>{e.action}</code>
                  {e.decision && <> decision <code>{e.decision}</code></>}
                  {e.reasonCode && <> reason <code>{e.reasonCode}</code></>}
                  {e.policyVersion && <> policy <code>{e.policyVersion}</code></>}
                </p>
                {e.findings && e.findings.length > 0 && (
                  <p className="meta">Findings: {e.findings.map((f) => f.code).join(', ')}</p>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

// --- Shell -----------------------------------------------------------------------------------------------------------
/** Shown while the environment is in Reset Maintenance Mode. Plain text only: no control, no focus, no animation, and a text label in addition to its colour (R21.5). */
function MaintenanceBanner() {
  return (
    <div className="maintenance-banner" role="status">
      <strong>Maintenance mode.</strong> An operator is resetting this environment. The views are read-only, and every change is refused until the operator ends maintenance. When a reset finishes, the audit history from before it does not survive.
    </div>
  );
}
export function App() {
  const hash = useHash();
  const [session, setSession] = useState<SessionBody | null | undefined>(undefined); // undefined: still checking

  const [maintenance, setMaintenance] = useState(false);
  const accept = useCallback((s: SessionBody | null) => {
    setCsrfToken(s?.csrfToken ?? null);
    setSession(s);
    setMaintenance(s?.maintenance === true);
  }, []);
  useEffect(() => {
    setMaintenanceListener(() => setMaintenance(true));
    return () => setMaintenanceListener(null);
  }, []);

  useEffect(() => {
    api.session().then(accept, () => accept(null));
  }, [accept]);
  // A session that ends or expires while a protected view is open: the view goes away and the same address asks for sign-in again (the server refuses the data either way).
  useEffect(() => {
    setUnauthenticatedListener(() => accept(null));
    return () => setUnauthenticatedListener(null);
  }, [accept]);


  const [route, queryText = ''] = hash.replace(/^#/, '').split('?');
  const query = new URLSearchParams(queryText);
  // Keyboard and screen-reader users: after a route change focus moves to the new page heading, and the document title names the page (WCAG 2.4.2, 2.4.3).
  // Focus moves ONLY when the route plus query differs from the one already shown, within the same signed-in or signed-out frame. The first route after a load, a sign-in or a sign-out, and
  // any repeated run of this effect (the shell can run it more than once while the session settles) leave focus alone, so the first Tab on a fresh page reaches the skip link. The standalone
  // sign-in form is not a frame page: it never moves focus on its own.
  const shownRoute = useRef<string | null>(null);
  useEffect(() => {
    if (session === undefined) return;
    if (session === null && !PUBLIC_ROUTES.has(route)) {
      shownRoute.current = null;
      return;
    }
    const key = `${session ? 'in' : 'out'}|${route}?${queryText}`;
    const previous = shownRoute.current;
    shownRoute.current = key;
    if (previous === null || previous === key || previous.split('|')[0] !== key.split('|')[0]) return;
    let tries = 0;
    let raf = 0;
    const focusHeading = () => {
      const h = document.querySelector<HTMLElement>('main h1');
      if (h) {
        h.setAttribute('tabindex', '-1');
        h.focus({ preventScroll: false });
        document.title = `${h.textContent ?? 'PurposeGovGate'} · PurposeGovGate`;
      } else if (tries++ < 30) raf = requestAnimationFrame(focusHeading);
    };
    raf = requestAnimationFrame(focusHeading);
    return () => cancelAnimationFrame(raf);
  }, [route, queryText, session]);
  if (session === undefined) return <p role="status" className="muted center">Loading…</p>;
  if (session === null) {
    // Signed out. The public addresses show the public frame; signing in from its dialog opens the Demo console. #/signin is the standalone fallback, which also opens the Demo console.
    // Any other address (a protected view, or #/demo itself) shows the standalone form at that address, and signing in returns to it: the intended destination is kept.
    const toDemo = (s: SessionBody) => {
      window.location.hash = DEMO_HREF;
      accept(s);
    };
    if (PUBLIC_ROUTES.has(route)) return <PublicApp route={route} onSignedIn={toDemo} />;
    return <SignInPage onSession={route === '/signin' ? toDemo : accept} />;
  }
  const timelineId = /^\/requests\/([0-9a-f-]{36})$/i.exec(route)?.[1];
  const agentId = /^\/agents\/([0-9a-f-]{36})$/i.exec(route)?.[1];
  const assetMatch = /^\/assets\/(usecases|datasets|tools)\/([0-9a-f-]{36})$/i.exec(route);
  const logout = async () => {
    try {
      await api.logout();
    } finally {
      accept(null);
      window.location.hash = '#/';
    }
  };

  return (
    <>
      {maintenance && <MaintenanceBanner />}
      <a className="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to main content</a>
      <AppShell route={route} session={session} onSignOut={() => void logout()}>
        {timelineId ? (
          <TimelineView id={timelineId} canExport={session.account.roles.some((r) => r === 'Auditor' || r === 'Administrator')} />
        ) : agentId ? (
          <AgentView id={agentId} />
        ) : assetMatch ? (
          <AssetView kind={assetMatch[1]!.toLowerCase()} id={assetMatch[2]!} />
        ) : route === '/dashboard' ? (
          <Dashboard generation={session.environmentGeneration} maintenance={maintenance} />
        ) : route === '/audit' ? (
          <AuditView query={query} />
        ) : route === '/monitoring' ? (
          <Monitoring roles={session.account.roles} />
        ) : route === '/limitations' ? (
          <LimitationsView />
        ) : route === '/requests' ? (
          <Requests />
        ) : route === '/outbox' ? (
          <Outbox />
        ) : route === '/governance' ? (
          <Governance roles={session.account.roles} />
        ) : route === '/approvals' ? (
          <ApprovalQueue />
        ) : route === '/about' ? (
          <About />
        ) : route === '/contact' ? (
          <Contact roles={session.account.roles} />
        ) : (
          <Console />
        )}
      </AppShell>
    </>
  );
}
