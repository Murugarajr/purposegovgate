/**
 * Risk Tier wording (R7.2, R7.3, R7.8, R7.9). Kept free of any server-only import so the browser bundle stays small; a unit test compares the
 * guideline and label wording with the requirements text, so the two cannot drift apart unnoticed.
 */
export const TIERS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type Tier = (typeof TIERS)[number];

/** R7.2, word for word. */
export const TIER_GUIDELINES: Record<Tier, string> = {
  LOW: 'internal drafting, research, or non-sensitive summarization',
  MEDIUM: 'internal operational workflows using limited sensitive data',
  HIGH: 'customer communication, financial decision support, hiring-related processing, or production-affecting actions',
  CRITICAL: 'payments, legal commitments, production deployments, or irreversible destructive operations',
};

/** R7.8: how a Risk Tier is labelled wherever it is shown. */
export const TIER_LABEL = 'internal governance classification under configured Policy';
export const TIER_LEGEND = 'Risk tiers are internal governance classifications under configured Policy. They are not legal, regulatory or compliance determinations.';

export interface TierConsequences {
  /** Things that really happen in this system when the tier is chosen or changed. */
  enforced: string[];
  /** Things a reader might assume from a tier that this system does NOT do. */
  notEnforced: string[];
}

/**
 * R7.3: the governance consequences of choosing a tier. Only what is implemented is listed under `enforced`. The policy engine does not use the
 * tier, so the approval requirement is stated as tier-independent, and `notEnforced` says so plainly instead of implying tier-based enforcement.
 */
export function tierConsequences(tier: Tier): TierConsequences {
  const enforced = [
    'Saving a different tier increments the use case\'s version and is recorded in the audit trail with who changed it and why.',
    `Approval tasks for this use case are listed under "${tier} risk" in the approval queue, so approvers see the tier.`,
    tier === 'CRITICAL'
      ? 'Lowering this tier later needs a recorded reason and approval from a Reviewer other than the person who proposed it. Until then the tier stays CRITICAL (R7.6, R7.7).'
      : 'This tier can be changed directly. Choosing CRITICAL later would make any lowering need a Reviewer\'s approval (R7.6, R7.7).',
  ];
  const notEnforced = [
    'The tier does not decide which actions need approval, who approves, or how long an approval lasts. Those come from each Tool\'s risk level and operation type and from policy rules (R7.4, R7.5), listed below, and they are the same whichever tier is chosen.',
    'The policy engine does not read the tier. No extra check, limit or approval step is added or removed by choosing a higher or lower tier.',
  ];
  return { enforced, notEnforced };
}
