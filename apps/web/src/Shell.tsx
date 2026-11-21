import type { ReactNode } from 'react';
import type { SessionBody } from './api';
import { LogoMark } from './LogoMark';
// The application shell: a top bar and a grouped sidebar around the existing views. The routes, their names and the role gating are unchanged from the earlier header; only the arrangement
// and the styling are new. Nothing here fetches data. Hints beside a link are the themed names of the page it opens: they are aria-hidden, so the accessible name of a link stays its plain term.
export const GOVERNANCE_ROLES = ['Administrator', 'Reviewer', 'Security Owner', 'Business Owner', 'Data Owner', 'Legal Owner'];
export interface NavItem {
  href: string;
  label: string;
  /** The themed name of the page, shown beside the plain label (R21.6). Decorative for assistive technology. */
  hint?: string;
  active: (route: string) => boolean;
}
export interface NavGroup {
  title: string;
  items: NavItem[];
}
/** The navigation for the roles of the signed-in person. Same gating as before: Governance for the governance roles; Monitoring for those and for the Auditor. */
export function navGroups(roles: readonly string[]): NavGroup[] {
  const governs = roles.some((r) => GOVERNANCE_ROLES.includes(r));
  const monitors = governs || roles.includes('Auditor');
  const groups: NavGroup[] = [
    { title: 'Registry', items: [{ href: '#/dashboard', label: 'Dashboard', active: (r) => r === '/dashboard' }] },
    {
      title: 'Govern',
      items: [
        { href: '#/approvals', label: 'Approvals', hint: 'Threshold', active: (r) => r === '/approvals' },
        ...(governs ? [{ href: '#/governance', label: 'Governance', active: (r: string) => r === '/governance' }] : []),
      ],
    },
    {
      title: 'Evidence',
      items: [
        { href: '#/requests', label: 'Requests', active: (r) => r.startsWith('/requests') },
        { href: '#/audit', label: 'Audit search', hint: 'Black ledger', active: (r) => r === '/audit' },
        ...(monitors ? [{ href: '#/monitoring', label: 'Monitoring', hint: 'Watchtower', active: (r: string) => r === '/monitoring' }] : []),
        { href: '#/limitations', label: 'Limitations', active: (r) => r === '/limitations' },
      ],
    },
    {
      title: 'Demonstrate',
      items: [
        { href: '#/', label: 'Demo console', active: (r) => r === '/' },
        { href: '#/outbox', label: 'Outbox', active: (r) => r === '/outbox' },
      ],
    },
    // Platform: static pages, open to every signed-in role.
    {
      title: 'Platform',
      items: [
        { href: '#/about', label: 'About us', active: (r) => r === '/about' },
        { href: '#/contact', label: 'Contact', active: (r) => r === '/contact' },
      ],
    },
  ];
  return groups.filter((g) => g.items.length > 0);
}
function Sidebar({ route, roles }: { route: string; roles: readonly string[] }) {
  return (
    <aside className="sidebar">
      <nav aria-label="Main">
        {navGroups(roles).map((g) => (
          <div key={g.title} className="nav-group">
            <p className="nav-group-title">{g.title}</p>
            <ul>
              {g.items.map((item) => (
                <li key={item.href}>
                  <a href={item.href} aria-current={item.active(route) ? 'page' : undefined}>
                    {item.label}
                    {item.hint && <span className="nav-hint" aria-hidden="true">{item.hint}</span>}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <p className="env-note">
        <span className="env-note-title">Environment</span>
        Synthetic demonstration data only. The inventory is a record of what was registered, not automatic discovery.
      </p>
    </aside>
  );
}
/** The page frame. The skip link and the maintenance banner stay in App, before this, so they remain the first things in the document. */
export function AppShell({ route, session, onSignOut, children }: { route: string; session: SessionBody; onSignOut: () => void; children: ReactNode }) {
  // The dashboard and the requests list use the whole width after the sidebar. Every other view keeps the readable column it had. The top bar and the sidebar are identical on every route.
  const wide = route === '/dashboard' || route === '/requests';
  return (
    <div className="shell">
      <header className="topbar">
        <strong className="brand"><LogoMark className="brand-mark" /><span>Purpose<span className="brand-accent">Gov</span>Gate</span></strong>
        <span className="brand-tag">Agent action → governance gate</span>
        <div className="topbar-actions">
          <a className="btn btn-primary btn-small" href="#/">Open demo</a>
          <span className="who-am-i">{session.account.displayName}</span>
          <button type="button" className="secondary" onClick={onSignOut}>Sign out</button>
        </div>
      </header>
      <Sidebar route={route} roles={session.account.roles} />
      <main id="main" tabIndex={-1} className={wide ? 'wide' : undefined}>
        {children}
      </main>
    </div>
  );
}
