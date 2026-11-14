import { TIERS, TIER_GUIDELINES, TIER_LABEL, TIER_LEGEND, tierConsequences, type Tier } from './tier-text';

/** R7.8: a Risk Tier is never shown bare. The short label sits beside the value, and the full wording is its tooltip. */
export function TierBadge({ tier }: { tier: string }) {
  return (
    <span className="tier" title={`${tier}: ${TIER_LABEL}`}>
      {tier} <span className="note-inline">(internal governance classification)</span>
    </span>
  );
}
/** One legend line per view that shows tiers (R7.8, R7.9). */
export const TierLegend = () => <p className="muted tier-legend">{TIER_LEGEND}</p>;

export interface GuidanceAction {
  tool: string;
  operation: string;
  riskLevel: string;
  reasons: string[];
}

/**
 * Shown at the point where a tier is chosen, BEFORE anything is saved (R7.2, R7.3): the classification guidelines for every tier, the chosen
 * tier's governance consequences, which actions will require human approval now, and what the tier does not do.
 */
export function TierGuidance({ tier, actions }: { tier: Tier; actions: GuidanceAction[] }) {
  const c = tierConsequences(tier);
  return (
    <div className="tier-guidance" role="region" aria-label={`Guidance for the ${tier} risk tier`}>
      <TierLegend />
      <h3>Classification guidelines</h3>
      <ul>
        {TIERS.map((t) => (
          <li key={t} aria-current={t === tier ? 'true' : undefined}>
            <strong>{t}</strong> for {TIER_GUIDELINES[t]}{t === tier && <span className="note-inline"> (the tier you chose)</span>}
          </li>
        ))}
      </ul>
      <h3>Consequences of choosing {tier}</h3>
      <ul aria-label="What happens">{c.enforced.map((x, i) => <li key={i}>{x}</li>)}</ul>
      <h3>Actions that will require human approval</h3>
      {actions.length === 0 ? (
        <p>None of this use case&apos;s linked Tools is High-Impact today.</p>
      ) : (
        <ul aria-label="Actions that will require human approval">
          {actions.map((a) => <li key={a.tool}><code>{a.tool}</code> ({a.operation}): {a.reasons.join('; ')}</li>)}
        </ul>
      )}
      <h3>What the tier does not do</h3>
      <ul aria-label="Not enforced by the tier">{c.notEnforced.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  );
}
