import { Hero } from './Dashboard';
// The public landing page for a signed-out visitor: the dashboard's own hero (no data, no session) with "Try the demo", and a static overview of what the demo contains. Nothing here calls an
// API or shows a recorded value: the views it describes need a session, and the server enforces that whatever the browser shows.
const FEATURES: { title: string; body: string }[] = [
  { title: 'Dashboard', body: 'The recorded inventory, the approvals waiting for a decision and the newest audit events, limited to what your role may see.' },
  { title: 'Approvals', body: 'Requests that policy sends for a decision. A named owner with the right role approves or rejects; the person who asked cannot approve their own request.' },
  { title: 'Requests', body: 'Every request you may see, with the decision recorded for it and its audit timeline.' },
  { title: 'Audit search', body: 'The append-only audit trail, searchable by request, action, decision and time.' },
  { title: 'Outbox', body: 'Synthetic, undelivered messages written by the publishing flow. Nothing is sent anywhere.' },
];
export function DemoOverview() {
  return (
    <section className="panel demo-overview" aria-labelledby="overview-h">
      <p className="page-eyebrow">Static overview</p>
      <h2 id="overview-h">What’s in the demo</h2>
      <p className="muted panel-note">These views open after you sign in with a synthetic demo account. This page shows descriptions only: no live data, no recorded requests and no account details.</p>
      <ul className="overview-list">
        {FEATURES.map((f) => (
          <li key={f.title}>
            <h3>{f.title}</h3>
            <p>{f.body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
export function PublicLanding() {
  return (
    <section aria-labelledby="dash-h" className="dash-page circuit-bg">
      <Hero d={null} generation={null} maintenance={false} onRefresh={() => undefined} publicView />
      <DemoOverview />
    </section>
  );
}
