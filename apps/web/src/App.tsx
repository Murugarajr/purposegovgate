import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, api, setCsrfToken, type RequestSummary, type SessionBody, type Timeline, type Turn } from './api';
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

const errorMessage = (e: unknown) => (e instanceof ApiError ? errorText(e.code, e.status) : errorText('', -1));

function Badge({ decision, status }: { decision: string | null; status: string }) {
  return <span className={`badge badge-${decisionTone(decision, status)}`}>{decisionLabel(decision, status)}</span>;
}

// --- Login -----------------------------------------------------------------------------------------------------------
function Login({ onSession }: { onSession: (s: SessionBody) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      onSession(await api.login(String(f.get('username') ?? ''), String(f.get('password') ?? '')));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="card narrow">
      <h1>Sign in</h1>
      <p className="muted">Demo accounts are synthetic. Their passwords are in your local <code>.env</code> file.</p>
      <form onSubmit={submit}>
        <label htmlFor="username">Username</label>
        <input id="username" name="username" autoComplete="username" defaultValue="demo-requester" required />
        <label htmlFor="password">Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required />
        <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      {error && <p role="alert" className="error">{error}</p>}
    </main>
  );
}

// --- Demo console ----------------------------------------------------------------------------------------------------
interface ChatLine {
  id: number;
  from: 'you' | 'agent';
  text: string;
  turn?: Turn;
}
const EXAMPLES = ['Answer ticket TCK-1042', 'Look up the HR record for EMP-001', 'Please refund ticket TCK-1042'];

function Records({ records }: { records: Record<string, unknown>[] }) {
  if (records.length === 0) return <p className="muted">No records.</p>;
  const cols = Object.keys(records[0]!);
  return (
    <table className="records" aria-label="Records returned">
      <thead><tr>{cols.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
      <tbody>
        {records.map((r, i) => (
          <tr key={i}>{cols.map((c) => <td key={c}>{String(r[c] ?? '')}</td>)}</tr>
        ))}
      </tbody>
    </table>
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
        You talk to <strong>SupportRefundAgent v1.0</strong>. It is scripted and local; no AI model is called. Every action it takes goes through the governance gate.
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

// --- Requests list ---------------------------------------------------------------------------------------------------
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
      <h1 id="req-h">Requests</h1>
      <button type="button" className="secondary" onClick={() => void load()}>Refresh</button>
      {error && <p role="alert" className="error">{error}</p>}
      {rows === null && !error && <p role="status" className="muted">Loading…</p>}
      {rows?.length === 0 && <p className="muted">No requests yet. Use the demo console to create one.</p>}
      {rows && rows.length > 0 && (
        <table aria-label="Action requests">
          <thead>
            <tr><th scope="col">When</th><th scope="col">Requester</th><th scope="col">Resource</th><th scope="col">Outcome</th><th scope="col">Reason code</th><th scope="col"><span className="sr-only">Timeline</span></th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{formatTime(r.createdAt)}</td>
                <td>{r.requester ?? 'unknown'}</td>
                <td>{r.resourceName ?? r.actionType}</td>
                <td><Badge decision={r.decision} status={r.status} /></td>
                <td>{r.primaryReasonCode ? <code>{r.primaryReasonCode}</code> : <span className="muted">none</span>}</td>
                <td><a href={`#/requests/${r.id}`}>Timeline</a></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// --- Audit timeline --------------------------------------------------------------------------------------------------
function TimelineView({ id }: { id: string }) {
  const [data, setData] = useState<Timeline | null>(null);
  const [error, setError] = useState<string | null>(null);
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
      <h1 id="tl-h">Audit timeline</h1>
      {error && <p role="alert" className="error">{error}</p>}
      {!data && !error && <p role="status" className="muted">Loading…</p>}
      {data && (
        <>
          <p>
            <Badge decision={data.request.decision} status={data.request.status} />{' '}
            {data.request.primaryReasonCode && <code>{data.request.primaryReasonCode}</code>}
          </p>
          <dl className="facts">
            <dt>Resource</dt><dd>{data.request.resourceName ?? data.request.actionType}</dd>
            <dt>Requester</dt><dd>{data.request.requester ?? 'unknown'}</dd>
            <dt>Policy version</dt><dd>{data.request.policyVersion ?? 'none'}</dd>
          </dl>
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
export function App() {
  const hash = useHash();
  const [session, setSession] = useState<SessionBody | null | undefined>(undefined); // undefined: still checking

  const accept = useCallback((s: SessionBody | null) => {
    setCsrfToken(s?.csrfToken ?? null);
    setSession(s);
  }, []);

  useEffect(() => {
    api.session().then(accept, () => accept(null));
  }, [accept]);

  if (session === undefined) return <p role="status" className="muted center">Loading…</p>;
  if (session === null) return <Login onSession={accept} />;

  const route = hash.replace(/^#/, '');
  const timelineId = /^\/requests\/([0-9a-f-]{36})$/i.exec(route)?.[1];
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
      <header>
        <strong className="brand">PurposeGovGate</strong>
        <nav aria-label="Main">
          <a href="#/" aria-current={route === '/' ? 'page' : undefined}>Demo console</a>
          <a href="#/requests" aria-current={route.startsWith('/requests') ? 'page' : undefined}>Requests</a>
        </nav>
        <span className="who-am-i">{session.account.displayName}</span>
        <button type="button" className="secondary" onClick={() => void logout()}>Sign out</button>
      </header>
      <main>
        {timelineId ? <TimelineView id={timelineId} /> : route === '/requests' ? <Requests /> : <Console />}
      </main>
    </>
  );
}
