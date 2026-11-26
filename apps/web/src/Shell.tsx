import type { ReactNode } from 'react';
import type { SessionBody } from './api';
import { DEMO_HREF, DemoLink } from './DemoEntry';
import { Icon, type IconName } from './Icons';
import { LogoMark } from './LogoMark';
import { ThemeToggle } from './Theme';
// The application shell: a top bar and a grouped sidebar around the views. The signed-in routes, their names and the role gating are unchanged from the earlier header; only the arrangement and
// the styling are new. Nothing here fetches data. Hints beside a link are the themed names of the page it opens: they are aria-hidden, so the accessible name of a link stays its plain term.
// A signed-out visitor gets the same frame with the public navigation only (see publicNavGroups): no link to a view that needs a session, and no role-gated link at all.
export const GOVERNANCE_ROLES = ['Administrator', 'Reviewer', 'Security Owner', 'Business Owner', 'Data Owner', 'Legal Owner'];
export interface NavItem {
  href: string;
  label: string;
  /** The themed name of the page, shown beside the plain label (R21.6). Decorative for assistive technology. */
  hint?: string;
  /** A demo entry point: rendered as a DemoLink, so a signed-out visitor gets the sign-in dialog instead of a navigation. */
  demo?: boolean;
  /** The decorative outline icon shown before the label (aria-hidden; the label stays the accessible name). */
  icon: IconName;
  active: (route: string) => boolean;
}
export interface NavGroup {
  title: string;
  items: NavItem[];
}
/** The Demo console: #/demo is its address; signed in, #/ stays an alias of it for compatibility. */
const demoConsole: NavItem = { href: DEMO_HREF, label: 'Demo console', demo: true, icon: 'terminal', active: (r) => r === '/demo' || r === '/' };
/** The navigation for the roles of the signed-in person. Same gating as before: Governance for the governance roles; Monitoring for those and for the Auditor. */
export function navGroups(roles: readonly string[]): NavGroup[] {
  const governs = roles.some((r) => GOVERNANCE_ROLES.includes(r));
  const monitors = governs || roles.includes('Auditor');
  const groups: NavGroup[] = [
    { title: 'Registry', items: [{ href: '#/dashboard', label: 'Dashboard', icon: 'grid', active: (r) => r === '/dashboard' }] },
    {
      title: 'Govern',
      items: [
        { href: '#/approvals', label: 'Approvals', hint: 'Threshold', icon: 'shieldCheck', active: (r) => r === '/approvals' },
        ...(governs ? [{ href: '#/governance', label: 'Governance', icon: 'shield' as const, active: (r: string) => r === '/governance' }] : []),
      ],
    },
    {
      title: 'Evidence',
      items: [
        { href: '#/requests', label: 'Requests', icon: 'fileList', active: (r) => r.startsWith('/requests') },
        { href: '#/audit', label: 'Audit search', hint: 'Black ledger', icon: 'search', active: (r) => r === '/audit' },
        ...(monitors ? [{ href: '#/monitoring', label: 'Monitoring', hint: 'Watchtower', icon: 'activity' as const, active: (r: string) => r === '/monitoring' }] : []),
        { href: '#/limitations', label: 'Limitations', icon: 'warning', active: (r) => r === '/limitations' },
      ],
    },
    {
      title: 'Demonstrate',
      items: [demoConsole, { href: '#/outbox', label: 'Outbox', icon: 'tray', active: (r) => r === '/outbox' }],
    },
    // Platform: static pages, open to every signed-in role.
    {
      title: 'Platform',
      items: [
        { href: '#/about', label: 'About us', icon: 'info', active: (r) => r === '/about' },
        { href: '#/contact', label: 'Contact', icon: 'envelope', active: (r) => r === '/contact' },
      ],
    },
  ];
  return groups.filter((g) => g.items.length > 0);
}
/** The navigation for a signed-out visitor: the public pages, and the Demo console as a demo entry point (it opens the sign-in dialog). Nothing that needs a session, nothing role-gated. */
export function publicNavGroups(): NavGroup[] {
  return [
    {
      title: 'Explore',
      items: [
        { href: '#/', label: 'Home', icon: 'home', active: (r) => r === '/' || r === '' },
        { href: '#/about', label: 'About us', icon: 'info', active: (r) => r === '/about' },
        { href: '#/contact', label: 'Contact', icon: 'envelope', active: (r) => r === '/contact' },
        { href: '#/limitations', label: 'Limitations', icon: 'warning', active: (r) => r === '/limitations' },
      ],
    },
    { title: 'Demonstrate', items: [{ ...demoConsole, active: (r) => r === '/demo' }] },
  ];
}
function Sidebar({ route, groups }: { route: string; groups: NavGroup[] }) {
  return (
    <aside className="sidebar">
      <nav aria-label="Main">
        {groups.map((g) => (
          <div key={g.title} className="nav-group">
            <p className="nav-group-title">{g.title}</p>
            <ul>
              {g.items.map((item) => (
                <li key={item.href}>
                  {item.demo ? (
                    <DemoLink current={item.active(route)}>
                      <Icon name={item.icon} className="icon nav-icon" />
                      <span className="nav-label">{item.label}</span>
                    </DemoLink>
                  ) : (
                    <a href={item.href} aria-current={item.active(route) ? 'page' : undefined}>
                      <Icon name={item.icon} className="icon nav-icon" />
                      <span className="nav-label">{item.label}</span>
                      {item.hint && <span className="nav-hint" aria-hidden="true">{item.hint}</span>}
                    </a>
                  )}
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
      <ThemeToggle />
    </aside>
  );
}
/** The frame shared by the signed-in and the public shell. The skip link and the maintenance banner stay outside it, so they remain the first things in the document. */
// `wide`: the dashboard, the requests list and the public landing page use the whole width after the sidebar. Every other view keeps the readable column it had.
function Frame({ route, groups, wide, actions, children }: { route: string; groups: NavGroup[]; wide: boolean; actions: ReactNode; children: ReactNode }) {
  return (
    <div className="shell">
      <header className="topbar">
        <a href="#/" className="brand" aria-label="PurposeGovGate home"><LogoMark className="brand-mark" /><span>Purpose<span className="brand-accent">Gov</span>Gate</span></a>
        <span className="brand-tag">Agent action → governance gate</span>
        <div className="topbar-actions">{actions}</div>
      </header>
      <Sidebar route={route} groups={groups} />
      <main id="main" tabIndex={-1} className={wide ? 'wide' : undefined}>
        {children}
      </main>
    </div>
  );
}
const PUBLIC_GROUPS = publicNavGroups();
/** The public dock navigation: replaces the persistent left sidebar with a floating dock. Preserves exact links, accessible labels and icon structure. */
function PublicDock({ route, groups }: { route: string; groups: NavGroup[] }) {
  return (
    <aside className="public-dock-wrap">
      <nav aria-label="Main">
        <ul className="public-dock-list">
          {groups.flatMap((g) => g.items).map((item) => (
            <li key={item.href} className="public-dock-item">
              {item.demo ? (
                <DemoLink current={item.active(route)}>
                  <Icon name={item.icon} className="icon nav-icon" />
                  <span className="nav-label">{item.label}</span>
                </DemoLink>
              ) : (
                <a href={item.href} aria-current={item.active(route) ? 'page' : undefined}>
                  <Icon name={item.icon} className="icon nav-icon" />
                  <span className="nav-label">{item.label}</span>
                  {item.hint && <span className="nav-hint" aria-hidden="true">{item.hint}</span>}
                </a>
              )}
            </li>
          ))}
        </ul>
        <div className="public-dock-side">
          <ThemeToggle />
        </div>
      </nav>
      <p className="env-note public-env-note">
        <span className="env-note-title">Environment</span>
        Synthetic demonstration data only. The inventory is a record of what was registered, not automatic discovery.
      </p>
    </aside>
  );
}
/** The signed-in page frame. */
export function AppShell({ route, session, onSignOut, children }: { route: string; session: SessionBody; onSignOut: () => void; children: ReactNode }) {
  return (
    <Frame
      route={route}
      groups={navGroups(session.account.roles)}
      wide={route === '/dashboard' || route === '/requests'}
      actions={
        <>
          <DemoLink className="btn btn-primary btn-small">Open demo</DemoLink>
          <span className="who-am-i">{session.account.displayName}</span>
          <button type="button" className="secondary" onClick={onSignOut}>Sign out</button>
        </>
      }
    >
      {children}
    </Frame>
  );
}
/** The signed-out page frame: public navigation rendered as a centered floating dock (no sidebar), with "Open demo" and "Sign in" in the topbar. */
export function PublicShell({ route, children }: { route: string; children: ReactNode }) {
  return (
    <div className="shell shell-public">
      <header className="topbar">
        <a href="#/" className="brand" aria-label="PurposeGovGate home"><LogoMark className="brand-mark" /><span>Purpose<span className="brand-accent">Gov</span>Gate</span></a>
        <span className="brand-tag">Agent action → governance gate</span>
        <div className="topbar-actions">
          <DemoLink className="btn btn-primary btn-small">Open demo</DemoLink>
          <a className="btn btn-ghost btn-small" href="#/signin">Sign in</a>
        </div>
      </header>
      <PublicDock route={route} groups={PUBLIC_GROUPS} />
      <main id="main" tabIndex={-1} className={route === '/' || route === '' ? 'wide' : undefined}>
        {children}
      </main>
    </div>
  );
}
