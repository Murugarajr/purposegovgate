import { EMPTY_ALERTS_TEXT, LIMITATIONS, OWNER_ROLE_LABELS, RECORDED_INVENTORY_LABEL, RISK_TIER_LEGEND, EX1_NOTICE, type Limitation } from '@pgg/core';
import { sql } from 'kysely';
import type { Trx } from '../db/tx';
import { serverNow, type Clock } from '../time';
import { listAlerts, type AlertDto } from './alerts';
import { listDenials, listRecentDecisions, type DenialList, type RecentDecision } from './audit';
import { legacyIntegrationExists, readInventory, type Inventory } from './inventory';
import { requestVisible, type Visibility } from './visibility';
// The dashboard (R20.1 to R20.3, R20.5, D6). Everything on it comes from the same visibility definition as the lists it links to, so a count never reveals more than its list.
export interface Dashboard {
  serverTime: string;
  /** What kind of view this is: everything, only the viewer's assigned use cases, or only their own requests. */
  scope: 'ALL' | 'OWNER' | 'REQUESTER';
  scopeNote: string;
  labels: { inventory: string; riskTier: string; emptyAlerts: string };
  inventory: Inventory;
  /** False when the viewer's role has no inventory object (a plain Requester). The page says so instead of showing an empty list as if nothing existed. */
  inventoryAvailable: boolean;
  pendingApprovals: { total: number; items: { taskId: string; requestId: string; requiredRole: string; requiredRoleLabel: string; expiresAt: string }[] };
  recentDecisions: { total: number; items: RecentDecision[] };
  recordedDenials: DenialList;
  alerts: { total: number; items: AlertDto[] };
  alertsAvailable: boolean;
}
export async function readDashboard(q: Trx, vis: Visibility, clock?: Clock): Promise<Dashboard> {
  const now = await serverNow(q, clock);
  const scope = vis.all ? 'ALL' : vis.ownedUseCases.length > 0 ? 'OWNER' : 'REQUESTER';
  const inventory = await readInventory(q, vis);
  const pending = (
    await sql<{ id: string; request_id: string; required_role: string; expires_at: Date }>`
      select tk.id, tk.request_id, tk.required_role, tk.expires_at
      from approval_tasks tk join action_requests r on r.id = tk.request_id join agents ag on ag.id = r.agent_id
      where tk.status = 'PENDING' and tk.expires_at > ${now} and ${requestVisible(vis)} order by tk.created_at desc, tk.id limit 200`.execute(q)
  ).rows;
  const alertsAvailable = vis.all || vis.ownedUseCases.length > 0;
  return {
    serverTime: now.toISOString(), scope,
    scopeNote:
      scope === 'ALL' ? 'You see every registered object and every recorded event your role allows.'
        : scope === 'OWNER' ? 'You see only the use cases you are assigned to as an Accountable Owner, and what is linked to them.'
          : 'You see only your own requests. Inventory and alerts are not shown for your role.',
    labels: { inventory: RECORDED_INVENTORY_LABEL, riskTier: RISK_TIER_LEGEND, emptyAlerts: EMPTY_ALERTS_TEXT },
    inventory, inventoryAvailable: scope !== 'REQUESTER',
    pendingApprovals: {
      total: pending.length,
      items: pending.slice(0, 10).map((t) => ({ taskId: t.id, requestId: t.request_id, requiredRole: t.required_role, requiredRoleLabel: OWNER_ROLE_LABELS[t.required_role] ?? t.required_role, expiresAt: new Date(t.expires_at).toISOString() })),
    },
    recentDecisions: await listRecentDecisions(q, vis, 10),
    recordedDenials: await listDenials(q, vis, { limit: 10 }),
    alerts: alertsAvailable ? await listAlerts(q, vis, { activeOnly: true, limit: 10 }) : { total: 0, items: [] },
    alertsAvailable,
  };
}
export interface LimitationsView {
  items: readonly Limitation[];
  /** Present only while a legacy seeded Integration without a recorded owner or version exists (EX-1). Derived from the data, never hard-coded. */
  dataDerived: { id: string; text: string }[];
}
/** The Limitations view (R25.4). Open to every authenticated user. */
export async function readLimitations(q: Trx): Promise<LimitationsView> {
  return { items: LIMITATIONS, dataDerived: (await legacyIntegrationExists(q)) ? [{ id: 'ex-1', text: EX1_NOTICE }] : [] };
}
