import { useContext, useEffect, useRef, useState } from 'react';
import { api } from './api';
import ghostShieldPng from './assets/ghost-guardian-shield.png';
import ghostShieldWebp from './assets/ghost-guardian-shield.webp';
import ghostPanelPng from './assets/ghost-curious-panel.png';
import ghostPanelWebp from './assets/ghost-curious-panel.webp';
import ghostPadlockPng from './assets/ghost-padlock-card.png';
import ghostPadlockWebp from './assets/ghost-padlock-card.webp';
import ghostKeyPng from './assets/ghost-playful-key.png';
import ghostKeyWebp from './assets/ghost-playful-key.webp';
import mansionJpg from './assets/haunted-mansion-3d.jpg';
import mansionWebp from './assets/haunted-mansion-3d.webp';
import mansionWebpSm from './assets/haunted-mansion-3d-sm.webp';
import heroSeal from './assets/hero-seal.svg';
import { DemoEntryContext, DemoLink } from './DemoEntry';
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

const GHOST_CREW = [
  {
    id: 'guardian',
    name: 'Ward Guardian',
    role: 'Holds the protective teal shield before high-impact tool execution',
    teleport: 'Approvals',
    href: '#/approvals',
    quote: "Halt! You didn't think that high-impact tool was running without human sign-off, did you? Policy guards the gate until you sign in!",
    bubbleBtn: 'Sign in to approve →',
    webp: ghostShieldWebp,
    png: ghostShieldPng,
  },
  {
    id: 'curious',
    name: 'Status Scout',
    role: 'Inspects telemetry, status lights, and audit event logs',
    teleport: 'Watchtower',
    href: '#/monitoring',
    quote: "Checking the wires! Telemetry and status lights look green, but you'll need a session to inspect the live watchtower dials.",
    bubbleBtn: 'Sign in to inspect →',
    webp: ghostPanelWebp,
    png: ghostPanelPng,
  },
  {
    id: 'padlock',
    name: 'Vault Keeper',
    role: 'Safeguards cryptographic locks and token authorization',
    teleport: 'Black Ledger',
    href: '#/audit',
    quote: "Locked tight! The Black Ledger is cryptographically sealed until authorized eyes appear. Sign in to search the trail.",
    bubbleBtn: 'Sign in to search →',
    webp: ghostPadlockWebp,
    png: ghostPadlockPng,
  },
  {
    id: 'playful',
    name: 'Key Carrier',
    role: 'Playfully holds the credential key ready for accountable actions',
    teleport: 'Outbox Vault',
    href: '#/outbox',
    quote: "Here's the credential key... almost! Sign in first, and I'll escort you straight into the quarantined outbox.",
    bubbleBtn: 'Sign in to unlock →',
    webp: ghostKeyWebp,
    png: ghostKeyPng,
  },
];

/**
 * 3D Halloween ghost companions in the hero section:
 * Whimsical, slightly mischievous, high-quality stylized 3D render characters that guide visitors through the gatehouse.
 * - Signed in: One-click teleport links jumping directly to each core governance pillar.
 * - Signed out (public): Interactive mischievous speech bubbles with guide quotes and one-tap sign-in triggers (Option B).
 */
function HeroGhostCrew({ publicView = false }: { publicView?: boolean }) {
  const crewRef = useRef<HTMLDivElement>(null);
  const [activeGhost, setActiveGhost] = useState<string | null>(null);
  const openDialog = useContext(DemoEntryContext);

  useEffect(() => {
    if (!activeGhost) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActiveGhost(null);
    };
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('.hero-ghost-crew')) {
        setActiveGhost(null);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', onDocClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', onDocClick);
    };
  }, [activeGhost]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (isReduced) return;

    const el = crewRef.current;
    if (!el) return;

    const cards = el.querySelectorAll<HTMLElement>('.hero-ghost-card');
    if (cards.length === 0) return;

    let animId: number;
    const start = performance.now();
    const configs = [
      { speedX: 0.9, speedY: 1.3, ampX: 4, ampY: 7, phase: 0 },
      { speedX: 1.1, speedY: 0.9, ampX: 5, ampY: 8, phase: 1.6 },
      { speedX: 1.2, speedY: 1.2, ampX: 4, ampY: 6, phase: 3.1 },
      { speedX: 0.8, speedY: 1.4, ampX: 5, ampY: 7, phase: 4.7 },
    ];

    const loop = (now: number) => {
      const t = (now - start) / 1000;
      cards.forEach((card, i) => {
        const c = configs[i % configs.length]!;
        if (card.matches(':hover') || card.classList.contains('hero-ghost-card-active')) return;
        const dx = Math.sin(t * c.speedX + c.phase) * c.ampX;
        const dy = Math.cos(t * c.speedY + c.phase) * c.ampY;
        card.style.setProperty('--float-x', `${dx.toFixed(2)}px`);
        card.style.setProperty('--float-y', `${dy.toFixed(2)}px`);
      });
      animId = requestAnimationFrame(loop);
    };

    animId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(animId);
  }, []);

  return (
    <div className="hero-ghost-crew" ref={crewRef}>
      <div className="hero-ghost-grid">
        {GHOST_CREW.map((ghost, idx) => {
          const isBubbleOpen = publicView && activeGhost === ghost.id;
          const cardClassName = `hero-ghost-card hero-ghost-${ghost.id} hero-ghost-delay-${idx + 1}${isBubbleOpen ? ' hero-ghost-card-active' : ''}`;
          const cardContent = (
            <>
              <div className="hero-ghost-aura" />
              <picture className="hero-ghost-picture">
                <source type="image/webp" srcSet={ghost.webp} />
                <img
                  src={ghost.png}
                  alt=""
                  className="hero-ghost-img"
                  width={280}
                  height={280}
                  loading="eager"
                  decoding="async"
                />
              </picture>
              <div className="hero-ghost-meta">
                <span className="hero-ghost-name">{ghost.name}</span>
                <span className="hero-ghost-role">{ghost.role}</span>
                <span className="hero-ghost-teleport">
                  {ghost.teleport} <span aria-hidden="true">→</span>
                </span>
              </div>
              {isBubbleOpen && (
                <div
                  className="hero-ghost-bubble"
                  role="region"
                  aria-label={`${ghost.name}'s message`}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                >
                  <div className="hero-ghost-bubble-head">
                    <span className="hero-ghost-bubble-name">{ghost.name}</span>
                    <button
                      type="button"
                      className="hero-ghost-bubble-close"
                      aria-label="Close message"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setActiveGhost(null);
                      }}
                    >
                      ×
                    </button>
                  </div>
                  <p className="hero-ghost-bubble-quote">“{ghost.quote}”</p>
                  <div className="hero-ghost-bubble-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-small hero-ghost-bubble-btn"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (openDialog) {
                          openDialog(e.currentTarget);
                        } else {
                          window.location.hash = '#/demo';
                        }
                      }}
                    >
                      {ghost.bubbleBtn}
                    </button>
                  </div>
                </div>
              )}
            </>
          );

          if (publicView) {
            return (
              <div
                key={ghost.id}
                role="button"
                tabIndex={0}
                className={cardClassName}
                aria-expanded={isBubbleOpen}
                onClick={(e) => {
                  e.preventDefault();
                  setActiveGhost((curr) => (curr === ghost.id ? null : ghost.id));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActiveGhost((curr) => (curr === ghost.id ? null : ghost.id));
                  }
                }}
              >
                {cardContent}
              </div>
            );
          }

          return (
            <a
              key={ghost.id}
              href={ghost.href}
              className={cardClassName}
            >
              {cardContent}
            </a>
          );
        })}
      </div>
    </div>
  );
}

// The hero's framed illustration: the "ledger seal" SVG drawn as code (see docs/ORIGINALITY.md), bundled by Vite as a file (never inlined as a data: URL, see vite.config.ts) and
// served from this origin, so the CSP (default-src 'self') is unchanged. It is decorative (alt="" inside an aria-hidden frame): it carries no information the text does not. The dashed trace over its lower edge is static. The caption sits
// outside the hidden frame so that everyone, including screen-reader users, is told the hero illustration and the circuit background are AI-generated.
function HeroArt({ publicView = false }: { publicView?: boolean }) {
  return (
    <figure className="hero-figure">
      <div className="hero-art" aria-hidden="true">
        <img className="hero-art-img" src={heroSeal} alt="" width={1200} height={900} decoding="async" />
        <svg className="hero-art-trace" viewBox="0 0 600 40" preserveAspectRatio="none" focusable="false">
          <path d="M0 30 L120 30 L150 10 L260 10 L290 30 L420 30 L450 8 L600 8" />
        </svg>
      </div>
      <HeroGhostCrew publicView={publicView} />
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
        <HeroArt publicView={publicView} />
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
