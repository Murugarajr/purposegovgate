import {
  CHECK_LIMITATION, DEMO_DEFAULT_LABEL, EMPTY_ALERTS_TEXT, PHRASE_CHECK_NOTE, SYNTHETIC_COST_LABEL, describeChecks, type CheckDescription, type MonitoringConfig,
} from '@pgg/core';
import { sql } from 'kysely';
import type { Trx } from '../db/tx';
import { latestMonitoringConfig, latestPhraseList } from '../monitor/settings';
import { serverNow, type Clock } from '../time';
import { listAlerts, type AlertDto } from './alerts';
import type { Visibility } from './visibility';
// The Monitoring view ("Watchtower", R18.15 to R18.21, task 22.2). It shows the check definitions with inputs, thresholds, windows and the limitation (R18.16), whether each check
// was actually evaluated (R18.15), and the Alerts the viewer may see. A check that could not be evaluated, or a monitor that has not completed a scan recently, is shown as
// NOT EVALUATED: never as passed and never as zero.
export const MONITOR_STALE_MS = 30_000;
export interface CheckView extends CheckDescription {
  /** `NOT_EVALUATED` carries a stable reason code. */
  evaluation: { status: 'EVALUATED' | 'NOT_EVALUATED'; reason: string | null; lastEvaluatedAt: string | null; lastAttemptAt: string | null; configVersion: number | null };
}
export interface MonitoringView {
  serverTime: string;
  monitor: { running: boolean; lastAttemptAt: string | null; gap: { from: string; to: string } | null; note: string };
  labels: { demoDefault: string; limitation: string; cost: string; phraseCheck: string; emptyAlerts: string };
  checks: CheckView[];
  configVersion: number;
  configCreatedAt: string;
  phrases: { version: number; versionId: string; count: number; entries: string[] };
  /** The editable values. Administrators only, because only they can change them. */
  editable: { config: MonitoringConfig } | null;
  alerts: { total: number; items: AlertDto[] };
}
export const canViewMonitoring = (vis: Visibility): boolean => vis.all || vis.ownedUseCases.length > 0;
export async function readMonitoring(q: Trx, vis: Visibility, clock?: Clock): Promise<MonitoringView> {
  const now = await serverNow(q, clock);
  const cfg = await latestMonitoringConfig(q);
  const list = await latestPhraseList(q);
  const statuses = (await sql<{ check_id: string; status: 'EVALUATED' | 'NOT_EVALUATED'; reason: string | null; last_attempt_at: Date; last_evaluated_at: Date | null; config_version: number | null }>`select * from monitor_check_status`.execute(q)).rows;
  const state = (await sql<{ gap_from: Date | null; gap_to: Date | null }>`select gap_from, gap_to from monitor_state`.execute(q)).rows[0];
  const lastAttempt = statuses.reduce<Date | null>((m, s) => (!m || new Date(s.last_attempt_at) > m ? new Date(s.last_attempt_at) : m), null);
  const running = !!lastAttempt && now.getTime() - lastAttempt.getTime() <= MONITOR_STALE_MS;
  const byId = new Map(statuses.map((s) => [s.check_id, s]));
  const checks = describeChecks(cfg.config).map<CheckView>((c) => {
    const s = byId.get(c.id);
    // A monitor that is not running, or a check never evaluated, is NOT EVALUATED. It is never shown as passed or as zero.
    const ok = running && s?.status === 'EVALUATED';
    return {
      ...c,
      evaluation: {
        status: ok ? 'EVALUATED' : 'NOT_EVALUATED', reason: ok ? null : !running ? 'MONITOR_NOT_RUNNING' : s ? (s.reason ?? 'NOT_RUN') : 'NOT_RUN',
        lastEvaluatedAt: s?.last_evaluated_at ? new Date(s.last_evaluated_at).toISOString() : null, lastAttemptAt: s ? new Date(s.last_attempt_at).toISOString() : null, configVersion: s?.config_version ?? null,
      },
    };
  });
  return {
    serverTime: now.toISOString(),
    monitor: {
      running, lastAttemptAt: lastAttempt ? lastAttempt.toISOString() : null,
      gap: state?.gap_from && state.gap_to ? { from: new Date(state.gap_from).toISOString(), to: new Date(state.gap_to).toISOString() } : null,
      note: running ? 'The monitor completed a scan within the last 30 seconds.' : 'The monitor has not completed a scan recently, so no check is shown as evaluated.',
    },
    labels: { demoDefault: DEMO_DEFAULT_LABEL, limitation: CHECK_LIMITATION, cost: SYNTHETIC_COST_LABEL, phraseCheck: PHRASE_CHECK_NOTE, emptyAlerts: EMPTY_ALERTS_TEXT },
    checks, configVersion: cfg.version, configCreatedAt: cfg.createdAt.toISOString(),
    phrases: { version: list.version, versionId: list.versionId, count: list.phrases.length, entries: list.phrases },
    editable: vis.viewer.roles.includes('Administrator') ? { config: cfg.config } : null,
    alerts: await listAlerts(q, vis, { activeOnly: true, limit: 50 }),
  };
}
