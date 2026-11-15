import { unitCost } from '@pgg/core';
import type { Trx } from '../db/tx';
import { latestMonitoringConfig } from '../monitor/settings';
// The durable invocation start (S5 repair of D3, migration 0009). One row per execution attempt that BEGAN.
//
// The units and the configuration version are read HERE, inside the caller's transaction, which already holds the shared governance lock. A monitoring configuration edit takes
// the exclusive lock, so it lands entirely before or entirely after this transaction, and the version persisted with the start is exactly the one committed when the lock was
// granted. Nothing later infers a price from timestamps. A configuration that cannot be read or does not validate throws, which fails the caller's transaction: an invocation whose
// start cannot be priced and recorded does not begin (fail closed), and is never counted.
export async function insertUsageStart(
  trx: Trx,
  a: { startId: string; requestId: string; agentId: string; kind: 'MODEL' | 'TOOL'; startedAt: Date },
): Promise<void> {
  const cfg = await latestMonitoringConfig(trx);
  await trx.insertInto('usage_starts').values({
    start_id: a.startId, request_id: a.requestId, agent_id: a.agentId, kind: a.kind, units: unitCost(a.kind, cfg.config), config_version: cfg.version, started_at: a.startedAt,
  }).execute();
}
