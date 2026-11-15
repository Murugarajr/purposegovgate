import { MonitoringConfigSchema, phraseVersionId, type MonitoringConfig } from '@pgg/core';
import type { Db } from '../db/pool';
import type { Trx } from '../db/tx';
type Q = Db | Trx;
export interface ActiveConfig {
  version: number;
  config: MonitoringConfig;
  createdAt: Date;
}
export interface ActivePhrases {
  version: number;
  /** `demo-phrases-v<N>`: stored with every draft check so a later list edit never rewrites what an earlier check matched against. */
  versionId: string;
  phrases: string[];
}
const parse = (raw: unknown): MonitoringConfig => MonitoringConfigSchema.parse(raw);
/** The latest monitoring configuration version. A row that no longer validates throws: the caller reports "not evaluated", never a silent default. */
export async function latestMonitoringConfig(q: Q): Promise<ActiveConfig> {
  const row = await (q as Db).selectFrom('monitoring_config_versions').selectAll().orderBy('version', 'desc').limit(1).executeTakeFirstOrThrow();
  return { version: row.version, config: parse(row.config), createdAt: new Date(row.created_at) };
}
export async function latestPhraseList(q: Q): Promise<ActivePhrases> {
  const row = await (q as Db).selectFrom('phrase_lists').selectAll().orderBy('version', 'desc').limit(1).executeTakeFirstOrThrow();
  return { version: row.version, versionId: phraseVersionId(row.version), phrases: row.phrases };
}
/** Every configuration version, oldest first. Small by construction (one row per administrator edit). */
export async function allMonitoringConfigs(q: Q): Promise<ActiveConfig[]> {
  const rows = await (q as Db).selectFrom('monitoring_config_versions').selectAll().orderBy('version').execute();
  return rows.map((r) => ({ version: r.version, config: parse(r.config), createdAt: new Date(r.created_at) }));
}
/** The configuration in effect at `at`: the newest version created at or before it (version 1 when none is older). Pricing a fact uses this, so an edit never reprices history. */
export function configInEffect(all: readonly ActiveConfig[], at: Date): ActiveConfig {
  let best = all[0]!;
  for (const c of all) if (c.createdAt.getTime() <= at.getTime()) best = c;
  return best;
}
