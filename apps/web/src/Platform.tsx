import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icons';
import { navGroups } from './Shell';
// The Platform pages: About us and Contact. Static text only: no data, no API call, no form. Contact lists two email addresses as plain mailto links and promises nothing about them
// (no response time, hours or service level, and no claim about how the inboxes are run). The wording is held to the README, the design and the Limitations page: an ALLOW is "allowed
// under configured policy", human approval applies where policy requires it, audit storage is append-only under normal application controls, and the gate governs the Supported Integration only.
const STEPS: { title: string; body: string }[] = [
  { title: 'Registered only', body: 'Agents, datasets, tools, models and permissions are recorded in the inventory before they can reach the gate. Nothing is discovered or inferred.' },
  { title: 'Purpose declared', body: 'Each request carries the purpose it claims to serve, the operation, the fields it wants and its material parameters.' },
  { title: 'Policy evaluated', body: 'Deterministic rules, scoped to agent, use case, purpose, resource, operation and environment, return a decision: allow, deny, require approval, or not decided when information is missing.' },
  { title: 'Human decides', body: 'Only where policy requires it, a named owner with the right role approves or rejects. The person who asked cannot approve their own request, and an approval that is not used in time expires and nothing runs. A request that policy allows needs no approval.' },
  { title: 'Bounded execution', body: 'An approval is bound to exactly the parameters it showed and can be used once. A changed parameter is a new request, never a silent substitution.' },
  { title: 'Evidence kept', body: 'Each decision, approval, execution and outcome is recorded as an audit event. Audit storage is append-only under normal application controls; it is not tamper-proof.' },
];
export function About() {
  return (
    <section aria-labelledby="about-h" className="platform-page">
      <div className="page-head">
        <div>
          <p className="page-eyebrow">About</p>
          <h1 id="about-h">About PurposeGovGate</h1>
          <p className="page-desc">A deterministic gate between an agent’s request and its effect, so that speed does not come at the cost of accountability.</p>
        </div>
        <div className="page-tools">
          <a className="btn btn-ghost btn-small" href="#/contact">Contact the team<span aria-hidden="true"> →</span></a>
        </div>
      </div>
      <section className="panel mission" aria-labelledby="mission-h">
        <p className="page-eyebrow">Mission</p>
        <h2 id="mission-h">Where policy says an agent’s action needs a person, keep a named, accountable one in the loop, and leave a record.</h2>
        <div className="trio">
          <div>
            <h3>The problem</h3>
            <p>Agents can already read records, send messages and move money. When something goes wrong, the trail often shows what a model produced, not which person was accountable for allowing it.</p>
          </div>
          <div>
            <h3>The gate</h3>
            <p>PurposeGovGate sits between a registered agent and the effect it wants. A request that comes through the Gateway is checked against the purpose it declares, the permissions it holds and the configured policy before anything runs.</p>
          </div>
          <div>
            <h3>The limits</h3>
            <p>It governs the Supported Integration and what has been registered, not everything that exists. An allow means allowed under configured policy: it is not a legal, regulatory or compliance determination.</p>
          </div>
        </div>
      </section>
      <section className="panel" aria-labelledby="gate-h">
        <h2 id="gate-h">How the gate works</h2>
        <p className="muted gate-note">Every governed request follows the same steps, in the same order.</p>
        <ol className="steps">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <span className="step-n" aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
              <div>
                <h3>{s.title}</h3>
                <p>{s.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
      <p className="muted platform-foot">The inventory is recorded, not discovered. <a href="#/limitations">Read the full list of limitations</a></p>
    </section>
  );
}
const CHECKLIST: { label: string; body: string }[] = [
  { label: 'Request or correlation ID', body: 'The identifier of the request or its correlation ID, so the exact decision can be found in the audit trail.' },
  { label: 'Agent key and version', body: 'The agent name and version as registered in the inventory.' },
  { label: 'Timestamp and timezone', body: 'When it happened. Times in this application are shown in UTC.' },
  { label: 'Resource and operation', body: 'Which dataset or tool, which operation, and which fields were involved.' },
  { label: 'Expected vs observed behavior', body: 'One sentence each. The message shown on screen helps more than a summary.' },
  { label: 'Approval reference, if applicable', body: 'If an approval was involved, the approval task or the role of the approver.' },
];
/** One contact card: icon and title, what it is for, and the address as a mailto link (selectable text that wraps on narrow screens). The cards share a row and its height. */
function ContactCard({ id, icon, title, address, children }: { id: string; icon: IconName; title: string; address: string; children: ReactNode }) {
  return (
    <section className="panel contact-card" aria-labelledby={id}>
      <div className="card-head">
        <Icon name={icon} className="icon card-icon" />
        <h2 id={id}>{title}</h2>
      </div>
      <p>{children}</p>
      <p className="contact-address">
        <a href={`mailto:${address}`}>{address}</a>
      </p>
    </section>
  );
}
export function Contact({ roles }: { roles: readonly string[] }) {
  const governanceLink = navGroups(roles).some((g) => g.items.some((i) => i.href === '#/governance')); // the same gating as the sidebar item
  return (
    <section aria-labelledby="contact-h" className="platform-page">
      <div className="page-head">
        <div>
          <p className="page-eyebrow">Contact</p>
          <h1 id="contact-h">Contact and support</h1>
          <p className="page-desc">What to gather before you ask a question about a decision, so it can be answered without a second round trip.</p>
        </div>
        <div className="page-tools">
          <a className="btn btn-ghost btn-small" href="#/about"><span aria-hidden="true">← </span>About the gate</a>
        </div>
      </div>
      <p className="notice" role="note">No response time, support hours or service level is stated for these addresses.</p>
      <div className="cards-2 contact-cards">
        <ContactCard id="support-h" icon="envelope" title="Support" address="support@purposegovgate.com">
          Questions about using the demo, reading a decision or finding a request in the audit trail.
        </ContactCard>
        <ContactCard id="security-h" icon="shield" title="Security and incidents" address="security@purposegovgate.com">
          A suspected unauthorised agent action, a governance bypass or a disputed approval. Suspending an agent is a governance action, not a message: an Administrator or Security Owner applies it
          {governanceLink && <> from <a href="#/governance">Governance actions</a></>}.
        </ContactCard>
      </div>
      <section className="panel" aria-labelledby="include-h">
        <h2 id="include-h">What to include</h2>
        <ul className="checklist">
          {CHECKLIST.map((c) => (
            <li key={c.label}>
              <h3>{c.label}</h3>
              <p>{c.body}</p>
            </li>
          ))}
        </ul>
        <p className="muted card-note">This demo holds synthetic data only. Do not include passwords, access tokens or real customer data in anything you write down.</p>
      </section>
    </section>
  );
}
