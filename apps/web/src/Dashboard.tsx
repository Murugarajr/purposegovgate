import { api } from './api';
import { eventText, formatTime } from './text';
import { DashboardBodyView, ErrorNote, Loading, useLoad } from './Views';
import type { AuditSearchBody, DashboardBody } from './views-types';
// The dashboard: a hero with the way into the real Demo console, the existing role-scoped sections (unchanged, in Views.tsx) and a panel of the newest audit events the person may see.
// Everything shown comes from GET /api/v1/dashboard, GET /api/v1/audit or the session. There is no decision-mix card: no endpoint reports initial decisions per period, and counting events
// would not mean the same thing. A widget that has no honest source is left out, not filled in.
const SCOPE_LABEL: Record<DashboardBody['scope'], string> = { ALL: 'every registered object', OWNER: 'your use cases', REQUESTER: 'your own requests' };
// The last eight characters of the environment generation identify it on screen. The full value is in the audit trail.
const shortGeneration = (g: string) => g.slice(-8);
function Hero({ d, generation, maintenance, onRefresh }: { d: DashboardBody | null; generation: string | null; maintenance: boolean; onRefresh: () => void }) {
  return (
    <div className="hero">
      <div className="hero-eyebrow">
        <span>Agent action → governance gate</span>
        <span className={maintenance ? 'mode mode-maintenance' : 'mode'}>{maintenance ? 'Maintenance' : 'Normal'}</span>
      </div>
      <h1 id="dash-h">Dashboard</h1>
      <p className="hero-title">
        Let agents work.
        <span className="hero-accent">Make humans accountable</span>
        for what matters.
      </p>
      <p className="hero-copy">
        Every request is checked against the registered agent, its approved purpose, its permissions and the configured policy before anything runs. The same input gives the same decision, and
        high-impact actions wait for a named accountable person.
      </p>
      <div className="hero-actions">
        <a className="btn btn-primary" href="#/">Try the demo</a>
        <a className="btn btn-ghost" href="#/approvals">Approval queue{d ? `: ${d.pendingApprovals.total} waiting` : ''}</a>
        <button type="button" className="secondary" onClick={onRefresh}>Refresh</button>
      </div>
      <ul className="meta-tags" aria-label="About this view">
        {generation && <li className="meta-tag"><span>Generation</span>{shortGeneration(generation)}</li>}
        {d && <li className="meta-tag"><span>Showing</span>{SCOPE_LABEL[d.scope]}</li>}
        {d && <li className="meta-tag"><span>As of</span>{formatTime(d.serverTime)}</li>}
      </ul>
    </div>
  );
}
function ActivityPanel() {
  const { data, error } = useLoad(() => api.get<AuditSearchBody>('/audit?limit=8'));
  return (
    <section className="panel" aria-labelledby="act-h">
      <h2 id="act-h">Recent audit events</h2>
      <p className="muted panel-note">The newest events you may see, newest first. Each opens its request timeline.</p>
      {error && <p role="alert" className="error">The audit events could not be loaded. {error}</p>}
      {!data && !error && <Loading />}
      {data && data.events.length === 0 && <p className="muted">No audit events are visible to you yet.</p>}
      {data && data.events.length > 0 && (
        <>
          <ol className="activity">
            {data.events.map((e) => (
              <li key={e.eventId}>
                <span className="activity-seq">#{e.seq}</span>
                <span className="activity-body">
                  <span className="activity-action">{eventText(e.action)}</span>
                  <span className="activity-meta">
                    {e.actorType.toLowerCase()} {e.actorId.length > 12 ? `${e.actorId.slice(0, 8)}…` : e.actorId}
                    {e.decision ? ` · ${e.decision.replaceAll('_', ' ').toLowerCase()}` : ''}
                  </span>
                  <span className="activity-meta">{formatTime(e.ts)}{e.requestId && <> · <a href={`#/requests/${e.requestId}`}>Timeline</a></>}</span>
                </span>
              </li>
            ))}
          </ol>
          <p className="muted panel-note">{data.total} events in all. <a href="#/audit">Search the audit trail</a></p>
        </>
      )}
    </section>
  );
}
export function Dashboard({ generation, maintenance }: { generation: string | null; maintenance: boolean }) {
  const { data, error, reload } = useLoad(() => api.get<DashboardBody>('/dashboard'));
  return (
    <section aria-labelledby="dash-h">
      <Hero d={data} generation={generation} maintenance={maintenance} onRefresh={() => void reload()} />
      <div className="dash-grid">
        <div className="dash-main">
          {error && <ErrorNote text={error} />}
          {!data && !error && <Loading />}
          {data && <DashboardBodyView d={data} />}
        </div>
        <div className="dash-side">
          <ActivityPanel />
        </div>
      </div>
    </section>
  );
}
