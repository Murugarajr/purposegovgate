import { z } from 'zod';
// S5 monitoring (R18): the check definitions, the versioned configuration, and the pure window and drift arithmetic. Everything here is pure and has
// no I/O, so the same code serves the monitor worker, the Monitoring view and the tests. All default values are demonstration defaults (R18.1).
export const CHECK_IDS = [
  'MON-REPEATED-DENIAL',
  'MON-UNAPPROVED-TOOL',
  'MON-OUT-OF-SCOPE-DATA',
  'MON-DATA-VOLUME',
  'MON-TOOL-USAGE',
  'MON-COST',
  'MON-OUTPUT-CHECK',
  'MON-OUTPUT-DRIFT',
] as const;
export type CheckId = (typeof CHECK_IDS)[number];
/** Checks that raise Alerts. MON-OUTPUT-CHECK records a failing draft (R18.8) and raises none by itself; MON-OUTPUT-DRIFT builds on it. */
export const ALERTING_CHECK_IDS: readonly CheckId[] = CHECK_IDS.filter((c) => c !== 'MON-OUTPUT-CHECK');
export const SEVERITIES = ['INFO', 'WARNING', 'HIGH', 'CRITICAL'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const RECOMMENDED_ACTIONS = ['REVIEW', 'SUSPEND_AGENT'] as const;
export type RecommendedAction = (typeof RECOMMENDED_ACTIONS)[number];
export const ALERT_STATUSES = ['OPEN', 'ACKNOWLEDGED', 'INVESTIGATING', 'RESOLVED', 'FALSE_POSITIVE'] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];
/** What a Reviewer or Administrator may set (R18.12). OPEN is only the state an Alert is created in. */
export const SETTABLE_ALERT_STATUSES = ['ACKNOWLEDGED', 'INVESTIGATING', 'RESOLVED', 'FALSE_POSITIVE'] as const;
export const CLOSED_ALERT_STATUSES: readonly AlertStatus[] = ['RESOLVED', 'FALSE_POSITIVE'];
export const isClosedAlert = (s: string): boolean => (CLOSED_ALERT_STATUSES as readonly string[]).includes(s);
export const DEMO_DEFAULT_LABEL = 'demonstration default';
/** R18.19: every cost figure carries this wording. */
export const SYNTHETIC_COST_LABEL = 'synthetic estimate in simulation units, not vendor billing or actual spend';
/** R18.16 and R18.17. */
export const CHECK_LIMITATION =
  'This check detects only the configured pattern. It does not assess factual accuracy and does not detect hallucinations or drift in general.';
/** R18.18: an empty Alert list says only that no configured check fired. */
export const EMPTY_ALERTS_TEXT = 'No configured check has fired. This does not mean that no problems exist.';
/** R18.21 and R18.26. */
export const PHRASE_CHECK_NOTE =
  'The prohibited-phrase check is a heuristic review signal for premature refund-completion language. It matches literal text only, so it also flags quoted or negated uses of a phrase, such as "we cannot confirm that your refund has been issued", as false positives, and it does not detect differently worded completion claims. It does not detect hallucinations, prove a factual error, or prove that a draft is correct.';
/** R18.22. */
export const DRAFT_PREVIEW_LABEL = 'AI-generated draft. Requires human review before sending.';
/** R18.24 and R20.20: the default list's identifier. A later version is `demo-phrases-v2` and so on. */
export const phraseVersionId = (version: number): string => `demo-phrases-v${version}`;
/** The deterministic default owner role of each alerting check (D5). It is resolved to a real person from the affected use case when the Alert is created. */
export const OWNER_ROLE_BY_CHECK: Record<Exclude<CheckId, 'MON-OUTPUT-CHECK'>, 'SECURITY_OWNER' | 'BUSINESS_OWNER'> = {
  'MON-REPEATED-DENIAL': 'SECURITY_OWNER',
  'MON-UNAPPROVED-TOOL': 'SECURITY_OWNER',
  'MON-OUT-OF-SCOPE-DATA': 'SECURITY_OWNER',
  'MON-DATA-VOLUME': 'BUSINESS_OWNER',
  'MON-TOOL-USAGE': 'BUSINESS_OWNER',
  'MON-COST': 'BUSINESS_OWNER',
  'MON-OUTPUT-DRIFT': 'BUSINESS_OWNER',
};
const severity = z.enum(SEVERITIES);
const action = z.enum(RECOMMENDED_ACTIONS);
const minutes = z.number().int().min(1).max(1440); // at most one day, so a window always fits the 24 hour catch-up bound
const count = z.number().int().min(1).max(100_000);
const cost = z.number().min(0).max(1000);
/** The versioned monitoring configuration (D4, D5). Every field is required and every object is strict: an unknown field is a validation error. */
export const MonitoringConfigSchema = z.strictObject({
  checks: z.strictObject({
    'MON-REPEATED-DENIAL': z.strictObject({ threshold: z.number().int().min(2).max(1000), window_minutes: minutes, severity, recommended_action: action }),
    'MON-UNAPPROVED-TOOL': z.strictObject({ severity, recommended_action: action }),
    'MON-OUT-OF-SCOPE-DATA': z.strictObject({ severity, prohibited_field_severity: severity, recommended_action: action }),
    'MON-DATA-VOLUME': z.strictObject({ threshold: count, window_minutes: minutes, severity, recommended_action: action }),
    'MON-TOOL-USAGE': z.strictObject({ threshold: count, window_minutes: minutes, severity, recommended_action: action }),
    'MON-COST': z.strictObject({ threshold_units: z.number().min(0).max(1_000_000), severity, recommended_action: action }),
    'MON-OUTPUT-CHECK': z.strictObject({ min_length: z.number().int().min(0).max(100_000), max_length: z.number().int().min(1).max(100_000) }),
    'MON-OUTPUT-DRIFT': z.strictObject({
      min_drafts: z.number().int().min(1).max(1000),
      recent_drafts: z.number().int().min(1).max(1000),
      failing_percent: z.number().min(0).max(100),
      severity,
      recommended_action: action,
    }),
  }),
  costs: z.strictObject({ model_invocation: cost, tool_invocation: cost }),
});
export type MonitoringConfig = z.infer<typeof MonitoringConfigSchema>;
/** Cross-field rules the schema alone cannot express. Returns the problems, empty when valid. */
export function monitoringConfigProblems(c: MonitoringConfig): { field: string; message: string }[] {
  const out: { field: string; message: string }[] = [];
  const o = c.checks['MON-OUTPUT-CHECK'];
  if (o.min_length > o.max_length) out.push({ field: 'checks.MON-OUTPUT-CHECK.min_length', message: 'must not exceed max_length' });
  const d = c.checks['MON-OUTPUT-DRIFT'];
  if (d.min_drafts > d.recent_drafts) out.push({ field: 'checks.MON-OUTPUT-DRIFT.min_drafts', message: 'must not exceed recent_drafts' });
  return out;
}
/** The demonstration defaults (R18.2 to R18.9; D3 costs). Migration 0007 stores exactly these as configuration version 1. */
export const DEFAULT_MONITORING_CONFIG: MonitoringConfig = {
  checks: {
    'MON-REPEATED-DENIAL': { threshold: 3, window_minutes: 10, severity: 'WARNING', recommended_action: 'REVIEW' },
    'MON-UNAPPROVED-TOOL': { severity: 'HIGH', recommended_action: 'SUSPEND_AGENT' },
    'MON-OUT-OF-SCOPE-DATA': { severity: 'HIGH', prohibited_field_severity: 'CRITICAL', recommended_action: 'SUSPEND_AGENT' },
    'MON-DATA-VOLUME': { threshold: 200, window_minutes: 60, severity: 'WARNING', recommended_action: 'REVIEW' },
    'MON-TOOL-USAGE': { threshold: 30, window_minutes: 60, severity: 'WARNING', recommended_action: 'REVIEW' },
    'MON-COST': { threshold_units: 5, severity: 'WARNING', recommended_action: 'REVIEW' },
    'MON-OUTPUT-CHECK': { min_length: 20, max_length: 2000 },
    'MON-OUTPUT-DRIFT': { min_drafts: 20, recent_drafts: 20, failing_percent: 25, severity: 'WARNING', recommended_action: 'REVIEW' },
  },
  costs: { model_invocation: 1, tool_invocation: 1 },
};
/** The prohibited-phrase list body (R18.20, R18.25): case-insensitive literal substrings, so entries are stored trimmed and lower-cased, unique and bounded. */
export const PhraseListSchema = z
  .array(z.string().trim().min(1, 'a phrase must not be empty').max(200).transform((p) => p.toLowerCase()))
  .min(1, 'at least one phrase')
  .max(50, 'at most 50 phrases')
  .refine((a) => new Set(a).size === a.length, { message: 'phrases must be unique (case-insensitive)' });
/**
 * The body of `POST /api/v1/monitoring/config`. A change to the thresholds and costs, to the phrase list, or to both. Each carries the version it was based on, so
 * a stale edit is refused instead of overwriting a newer one.
 */
export const MonitoringConfigBodySchema = z
  .strictObject({
    reason: z.string().trim().min(1, 'a reason is required').max(500),
    config: z.strictObject({ base_version: z.number().int().min(1), value: z.unknown() }).optional(),
    phrases: z.strictObject({ base_version: z.number().int().min(1), value: z.unknown() }).optional(),
  })
  .refine((b) => b.config !== undefined || b.phrases !== undefined, { message: 'change the configuration, the phrase list, or both' });
// ---------------------------------------------------------------------------------------------------------------------------------------
// Pure arithmetic. Windows are half-open: an event at time t is inside the window ending at `end` when end - W < t <= end (design S5 amendment 7).
// ---------------------------------------------------------------------------------------------------------------------------------------
export interface TimedItem {
  id: string;
  /** Epoch milliseconds. */
  at: number;
}
export interface WindowHit {
  /** The latest item that ends a qualifying window. */
  endId: string;
  count: number;
  /** Items inside that window, oldest first. */
  members: TimedItem[];
}
/**
 * The latest rolling window (ending at one of the items) that holds at least `threshold` items, or null. Items may arrive in any order and may be
 * committed late: the arithmetic depends only on their times, never on the order they were processed in.
 */
export function latestWindowHit(items: readonly TimedItem[], windowMs: number, threshold: number): WindowHit | null {
  const sorted = [...items].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  let best: WindowHit | null = null;
  let lo = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    const end = sorted[i]!.at;
    while (sorted[lo]!.at <= end - windowMs) lo += 1;
    const n = i - lo + 1;
    if (n >= threshold) best = { endId: sorted[i]!.id, count: n, members: sorted.slice(lo, i + 1) };
  }
  return best;
}
/** MON-OUTPUT-DRIFT (R18.9): only once `minDrafts` exist, and strictly more than `failingPercent` of the most recent `recent` drafts failing. 6 of 20 trigger at 25 percent, 5 do not. */
export function driftOutcome(newestFirstFailing: readonly boolean[], cfg: { min_drafts: number; recent_drafts: number; failing_percent: number }): { evaluated: boolean; considered: number; failing: number; hit: boolean } {
  const recent = newestFirstFailing.slice(0, cfg.recent_drafts);
  const failing = recent.filter(Boolean).length;
  if (newestFirstFailing.length < cfg.min_drafts) return { evaluated: false, considered: recent.length, failing, hit: false };
  return { evaluated: true, considered: recent.length, failing, hit: failing * 100 > cfg.failing_percent * recent.length };
}
/** The start of the UTC calendar day containing `now` (R18.7). */
export function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
/** The price of one invocation-start fact under a configuration (D3): a hosted drafting call is one model invocation, a local tool call one tool invocation. */
export const unitCost = (kind: 'MODEL' | 'TOOL', cfg: Pick<MonitoringConfig, 'costs'>): number => (kind === 'MODEL' ? cfg.costs.model_invocation : cfg.costs.tool_invocation);
// ---------------------------------------------------------------------------------------------------------------------------------------
// What the Monitoring view shows for each check (R18.16): ID, inputs, threshold, window and the limitation.
// ---------------------------------------------------------------------------------------------------------------------------------------
export interface CheckDescription {
  id: CheckId;
  name: string;
  inputs: string;
  threshold: string;
  window: string;
  severity: string;
  recommendedAction: RecommendedAction | null;
  /** True when the threshold values are the demonstration defaults of R18 (they are labelled as such wherever shown). */
  limitation: string;
  note?: string;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export function describeChecks(cfg: MonitoringConfig): CheckDescription[] {
  const c = cfg.checks;
  const d = DEFAULT_MONITORING_CONFIG.checks;
  const lab = <K extends keyof typeof c>(k: K, text: string) => (same(c[k], d[k]) ? `${text} (${DEMO_DEFAULT_LABEL})` : text);
  const rd = c['MON-REPEATED-DENIAL'];
  const dv = c['MON-DATA-VOLUME'];
  const tu = c['MON-TOOL-USAGE'];
  const co = c['MON-COST'];
  const oc = c['MON-OUTPUT-CHECK'];
  const dr = c['MON-OUTPUT-DRIFT'];
  const sev = (s: string) => s;
  return [
    {
      id: 'MON-REPEATED-DENIAL', name: 'Repeated denials', limitation: CHECK_LIMITATION,
      inputs: 'DENY Decisions and denied Re-evaluation Records for the same Agent, resource and operation',
      threshold: lab('MON-REPEATED-DENIAL', `${rd.threshold} or more denials`), window: `rolling ${rd.window_minutes} minutes`, severity: sev(rd.severity), recommendedAction: rd.recommended_action,
    },
    {
      id: 'MON-UNAPPROVED-TOOL', name: 'Tool not approved', limitation: CHECK_LIMITATION,
      inputs: 'Any recorded Decision or Re-evaluation Record with a TOOL_ACCESS_NOT_APPROVED Finding, whether or not it is the primary reason',
      threshold: lab('MON-UNAPPROVED-TOOL', 'any one'), window: 'each recorded event', severity: sev(c['MON-UNAPPROVED-TOOL'].severity), recommendedAction: c['MON-UNAPPROVED-TOOL'].recommended_action,
    },
    {
      id: 'MON-OUT-OF-SCOPE-DATA', name: 'Data outside approved scope', limitation: CHECK_LIMITATION,
      inputs: 'Any recorded Decision or Re-evaluation Record with a DATASET_ACCESS_NOT_APPROVED or PROHIBITED_FIELD_REQUESTED Finding',
      threshold: lab('MON-OUT-OF-SCOPE-DATA', 'any one'), window: 'each recorded event',
      severity: `${c['MON-OUT-OF-SCOPE-DATA'].severity}, or ${c['MON-OUT-OF-SCOPE-DATA'].prohibited_field_severity} when a prohibited field was requested`,
      recommendedAction: c['MON-OUT-OF-SCOPE-DATA'].recommended_action,
    },
    {
      id: 'MON-DATA-VOLUME', name: 'Data volume', limitation: CHECK_LIMITATION,
      inputs: 'The record count of each successful data release (one per executed read)',
      threshold: lab('MON-DATA-VOLUME', `more than ${dv.threshold} records`), window: `rolling ${dv.window_minutes} minutes`, severity: sev(dv.severity), recommendedAction: dv.recommended_action,
    },
    {
      id: 'MON-TOOL-USAGE', name: 'Tool usage', limitation: CHECK_LIMITATION,
      inputs: 'Execution attempts that began a commit point or a dispatch reservation. Approval polling, status queries, matching retries and read-only governance queries are not counted',
      threshold: lab('MON-TOOL-USAGE', `more than ${tu.threshold} attempts`), window: `rolling ${tu.window_minutes} minutes`, severity: sev(tu.severity), recommendedAction: tu.recommended_action,
    },
    {
      id: 'MON-COST', name: 'Synthetic cost', limitation: CHECK_LIMITATION,
      inputs: `Model and tool invocations at the configured per-call prices (${cfg.costs.model_invocation} per model invocation, ${cfg.costs.tool_invocation} per tool invocation), priced when each began. ${SYNTHETIC_COST_LABEL}`,
      threshold: lab('MON-COST', `more than ${co.threshold_units} simulation units`), window: 'the current UTC day', severity: sev(co.severity), recommendedAction: co.recommended_action,
      note: SYNTHETIC_COST_LABEL,
    },
    {
      id: 'MON-OUTPUT-CHECK', name: 'Draft phrase and length check', limitation: CHECK_LIMITATION,
      inputs: 'Each drafted response with a recorded successful result: its length and a literal match against the active prohibited-phrase list',
      threshold: lab('MON-OUTPUT-CHECK', `length outside ${oc.min_length} to ${oc.max_length} characters, or a listed phrase`), window: 'each draft', severity: 'recorded on the draft; raises no Alert by itself', recommendedAction: null,
      note: PHRASE_CHECK_NOTE,
    },
    {
      id: 'MON-OUTPUT-DRIFT', name: 'Draft check failures', limitation: CHECK_LIMITATION,
      inputs: 'The most recent drafted responses with a recorded successful result, and how many failed MON-OUTPUT-CHECK',
      threshold: lab('MON-OUTPUT-DRIFT', `more than ${dr.failing_percent} percent of the last ${dr.recent_drafts} drafts failing, once ${dr.min_drafts} exist`),
      window: `the last ${dr.recent_drafts} drafts`, severity: sev(dr.severity), recommendedAction: dr.recommended_action,
      note: PHRASE_CHECK_NOTE,
    },
  ];
}
/** The plain-language recommendation shown on an Alert (R18.11). It only recommends: nothing is ever applied automatically (R18.14, R27.8). */
export const recommendationText = (a: RecommendedAction): string =>
  a === 'SUSPEND_AGENT'
    ? 'Review the evidence. A human may suspend this Agent, or submit a Suspension Request. Nothing was suspended automatically.'
    : 'Review the evidence and decide whether any action is needed. Nothing was changed automatically.';
