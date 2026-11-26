import { useEffect, useRef } from 'react';
import { api } from './api';
import mansionJpg from './assets/haunted-mansion-3d.jpg';
import mansionWebp from './assets/haunted-mansion-3d.webp';
import mansionWebpSm from './assets/haunted-mansion-3d-sm.webp';
import heroSeal from './assets/hero-seal.svg';
import { DemoLink } from './DemoEntry';
import { LogoMark } from './LogoMark';
import { eventText, formatTime } from './text';
import { DashboardBodyView, ErrorNote, Loading, useLoad } from './Views';
import type { AuditSearchBody, DashboardBody } from './views-types';
// The dashboard: a hero with the way into the real Demo console, the existing role-scoped sections (unchanged, in Views.tsx) and a panel of the newest audit events the person may see.
// Everything shown comes from GET /api/v1/dashboard, GET /api/v1/audit or the session. There is no decision-mix card: no endpoint reports initial decisions per period, and counting events
// would not mean the same thing. A widget that has no honest source is left out, not filled in.
const SCOPE_LABEL: Record<DashboardBody['scope'], string> = { ALL: 'every registered object', OWNER: 'your use cases', REQUESTER: 'your own requests' };
// The last eight characters of the environment generation identify it on screen. The full value is in the audit trail.
const shortGeneration = (g: string) => g.slice(-8);

/**
 * 3D Haunted Mansion & Gatehouse architectural backdrop: cinematic depth perspective with gothic Victorian spires,
 * glowing eerie windows, carved pumpkins along the cobblestone path, moonlit cloudscape, and atmospheric fog overlays.
 * Serves optimized WebP srcset with JPEG fallback and CSS dark-canvas background.
 */
function GatehouseScene() {
  return (
    <div className="gatehouse-backdrop" aria-hidden="true">
      <picture className="gatehouse-3d-picture">
        <source type="image/webp" srcSet={`${mansionWebpSm} 640w, ${mansionWebp} 1024w`} sizes="(max-width: 48rem) 640px, 1024px" />
        <img
          src={mansionJpg}
          alt=""
          className="gatehouse-3d-img"
          width={1024}
          height={576}
          decoding="async"
        />
      </picture>
      <div className="gatehouse-depth-overlay" />
    </div>
  );
}

// The hero's framed illustration: the "ledger seal" SVG drawn as code (see docs/ORIGINALITY.md), bundled by Vite as a file (never inlined as a data: URL, see vite.config.ts) and
// served from this origin, so the CSP (default-src 'self') is unchanged. It is decorative (alt="" inside an aria-hidden frame): it carries no information the text does not. The dashed trace over its lower edge is static. The caption sits
// outside the hidden frame so that everyone, including screen-reader users, is told the hero illustration and the circuit background are AI-generated.
function HeroArt() {
  return (
    <figure className="hero-figure">
      <div className="hero-art" aria-hidden="true">
        <img className="hero-art-img" src={heroSeal} alt="" width={1200} height={900} decoding="async" />
        <svg className="hero-art-trace" viewBox="0 0 600 40" preserveAspectRatio="none" focusable="false">
          <path d="M0 30 L120 30 L150 10 L260 10 L290 30 L420 30 L450 8 L600 8" />
        </svg>
      </div>
      <figcaption className="hero-figure-note">Hero illustration and circuit background are AI-generated.</figcaption>
    </figure>
  );
}
// `publicView` is the signed-out landing page: the same hero with "Try the demo" (a demo entry point: signed out, it opens the sign-in dialog), and the parts that need a session left out (the
// live mode label, the Approval queue count, Refresh and the session tags).
export function Hero({ d, generation, maintenance, onRefresh, publicView = false }: { d: DashboardBody | null; generation: string | null; maintenance: boolean; onRefresh: () => void; publicView?: boolean }) {
  const heroRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = heroRef.current;
    if (!el || typeof window === 'undefined') return;

    // Disabled for reduced motion or touch devices (Condition 6)
    const isReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isFine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    if (isReduced || !isFine) return;

    const onPointerMove = (e: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      const x = Math.round(e.clientX - rect.left);
      const y = Math.round(e.clientY - rect.top);
      el.style.setProperty('--lx', `${x}px`);
      el.style.setProperty('--ly', `${y}px`);
    };

    const onPointerLeave = () => {
      el.style.setProperty('--lx', '50%');
      el.style.setProperty('--ly', '35%');
    };

    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerleave', onPointerLeave);
    return () => {
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerleave', onPointerLeave);
    };
  }, []);

  return (
    <div className="hero" ref={heroRef}>
      <GatehouseScene />
      <div className="hero-inner">
        <div className="hero-main">
          <div className="hero-eyebrow">
            <LogoMark className="hero-mark" />
            <span className="hero-kicker">Agent action → governance gate</span>
            {!publicView && <span className={maintenance ? 'mode mode-maintenance' : 'mode'}>{maintenance ? 'Maintenance' : 'Normal'}</span>}
          </div>
          <h1 id="dash-h">{publicView ? 'PurposeGovGate' : 'Dashboard'}</h1>
          <p className="hero-title">
            <span className="hero-line">Let agents work.</span>{' '}
            <span className="hero-accent">Make humans accountable</span>{' '}
            <span className="hero-line">for what matters.</span>
          </p>
          <p className="hero-copy">
            Every request is checked against the registered agent, its approved purpose, its permissions and the configured policy before anything runs. The same input gives the same decision, and
            high-impact actions wait for a named accountable person.
          </p>
          <div className="hero-actions">
            <DemoLink className="btn btn-primary">Try the demo</DemoLink>
            {!publicView && (
              <>
                <a className="btn btn-ghost" href="#/approvals">Approval queue{d ? `: ${d.pendingApprovals.total} waiting` : ''}</a>
                <button type="button" className="secondary" onClick={onRefresh}>Refresh</button>
              </>
            )}
          </div>
          {!publicView && (
            <ul className="meta-tags" aria-label="About this view">
              {generation && <li className="meta-tag"><span>Generation</span>{shortGeneration(generation)}</li>}
              {d && <li className="meta-tag"><span>Showing</span>{SCOPE_LABEL[d.scope]}</li>}
              {d && <li className="meta-tag"><span>As of</span>{formatTime(d.serverTime)}</li>}
            </ul>
          )}
        </div>
        <HeroArt />
      </div>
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
      {data && data.events.length === 0 && <p className="muted empty-state">No audit events are visible to you yet.</p>}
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
    <section aria-labelledby="dash-h" className="dash-page circuit-bg">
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
