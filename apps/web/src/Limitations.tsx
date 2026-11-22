import { Icon, type IconName } from './Icons';
// The Limitations page layout (R25.4): the canonical statements (LIMITATIONS in @pgg/core/read-model, also served by /limitations) shown in topic cards. This module only arranges
// them: the full original text and its source are always shown, and the short headings are added navigation aids, never a replacement for the text. Grouping is by each statement's
// stable id, through the explicit map below, never by its position in the list. A statement whose id the map does not know is still shown, in a final "Other limitations" card,
// so a new canonical entry can never disappear from the page (a unit test also requires every canonical id to be mapped exactly once).
export interface LimitationEntry { id: string; text: string; source: string }
export interface LimitationGroup { id: string; title: string; icon: IconName; ids: readonly string[] }

/** Topic cards, in page order. Within a card, statements keep their canonical order. The card order also balances the two desktop columns (they fill top to bottom, first column first). */
export const LIMITATION_GROUPS: readonly LimitationGroup[] = [
  { id: 'scope', title: 'Scope and registered inventory', icon: 'grid', ids: ['recorded-inventory', 'gateway-scope'] },
  { id: 'execution', title: 'Execution, delivery and retries', icon: 'activity', ids: ['dispatch', 'delivered-information', 'status-versus-retry', 'first-release', 'infrastructure-failure'] },
  { id: 'decisions', title: 'Monitoring and governance decisions', icon: 'shieldCheck', ids: ['risk-tiers', 'monitoring', 'separation-of-duties', 'allowed-under-policy'] },
  { id: 'audit', title: 'Audit, storage and retention', icon: 'fileList', ids: ['audit-storage', 'retention', 'atomicity', 'unrecorded-rejections'] },
  { id: 'costs', title: 'Simulation and costs', icon: 'info', ids: ['cost'] },
];
export const OTHER_GROUP: LimitationGroup = { id: 'other', title: 'Other limitations', icon: 'warning', ids: [] };

/** A short descriptive heading per statement. It summarises; the original text below it is the statement. */
export const LIMITATION_HEADINGS: Readonly<Record<string, string>> = {
  'risk-tiers': 'Risk tiers are internal classifications',
  'recorded-inventory': 'The inventory is registered, not discovered',
  monitoring: 'Monitoring covers only the defined checks',
  'audit-storage': 'Append-only under application controls only',
  retention: 'Retention settings are not enforced',
  'gateway-scope': 'Only the Supported Integration is governed',
  atomicity: "Atomicity is limited to the System's own database",
  dispatch: 'At most one dispatch per operation',
  'unrecorded-rejections': 'Some rejections can go unrecorded',
  'separation-of-duties': 'Separation of duties is per account',
  'delivered-information': 'Delivered information cannot be recalled',
  'status-versus-retry': 'Status lookups and matching retries',
  'first-release': 'When a model result is withheld',
  'infrastructure-failure': 'Infrastructure failures are not denials',
  'allowed-under-policy': 'What an ALLOW outcome means',
  cost: 'Costs are synthetic estimates',
};

/** Groups the given statements by id. Every input statement appears exactly once in the result; unmapped ids go to OTHER_GROUP; empty groups are left out. */
export function groupLimitations(items: readonly LimitationEntry[]): { group: LimitationGroup; entries: LimitationEntry[] }[] {
  const groupOf = new Map<string, LimitationGroup>();
  for (const g of LIMITATION_GROUPS) for (const id of g.ids) groupOf.set(id, g);
  const byGroup = new Map<string, LimitationEntry[]>();
  for (const item of items) {
    const g = groupOf.get(item.id) ?? OTHER_GROUP;
    byGroup.set(g.id, [...(byGroup.get(g.id) ?? []), item]);
  }
  return [...LIMITATION_GROUPS, OTHER_GROUP].filter((g) => byGroup.has(g.id)).map((g) => ({ group: g, entries: byGroup.get(g.id)! }));
}

/**
 * The topic sections, one after another in a single reading flow (a register): no card around a section, a rule and space between sections. Each statement: its short
 * heading, its complete original text and its source as secondary metadata, in that order. Where the Limitations content area is wide enough, the heading hangs beside
 * the text and source (CSS container query); otherwise it sits above them. Nothing is collapsed.
 */
export function LimitationGroups({ items }: { items: readonly LimitationEntry[] }) {
  return (
    <div className="lim-groups">
      {groupLimitations(items).map(({ group, entries }) => (
        <section key={group.id} className="lim-group" aria-labelledby={`lim-g-${group.id}`}>
          <h2 id={`lim-g-${group.id}`} className="lim-section-title"><Icon name={group.icon} className="icon lim-section-icon" />{group.title}</h2>
          <ul className="lim-items">
            {entries.map((l) => (
              <li key={l.id} className="lim-item">
                {LIMITATION_HEADINGS[l.id] && <h3>{LIMITATION_HEADINGS[l.id]}</h3>}
                <p className="lim-text">{l.text}</p>
                <p className="lim-source"><span className="lim-source-label">Source</span> {l.source}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** The introduction shared by the public and the signed-in page; the public page adds its static-list note. */
export function LimitationsIntro({ publicView = false }: { publicView?: boolean }) {
  return (
    <div className="lim-intro">
      <p>What PurposeGovGate does and does not do. It enforces configured policy for the Supported Integration; it does not certify anything.</p>
      {publicView && (
        <p className="lim-note" role="note"><Icon name="info" className="icon lim-note-icon" /><span>This public list is static. Exception notices derived from the live demonstration environment are shown only after you sign in.</span></p>
      )}
    </div>
  );
}

/** Exception notices the server derives from the live environment (signed in only). Shown in their own panel only when there is at least one; no notice means no panel, never a "no issues" status. */
export function LiveExceptionNotices({ notices }: { notices: readonly { id: string; text: string }[] }) {
  if (notices.length === 0) return null;
  return (
    <section className="panel lim-live" aria-labelledby="lim-live-h">
      <h2 id="lim-live-h" className="lim-group-title"><Icon name="warning" className="icon lim-group-icon lim-live-icon" />Live exception notices</h2>
      <p className="panel-note muted">Derived from the live demonstration environment. They are in addition to the limitations below.</p>
      {notices.map((n) => <p key={n.id} className="notice" role="note"><strong>Known exception.</strong> {n.text}</p>)}
    </section>
  );
}
