import pg from 'pg';
import { dbUrl } from '../config/db-urls';
import { createDb } from '../db/pool';
import { migrateUp } from '../db/migrate';
import { MIGRATIONS_DIR } from '../db/migrate-cli';
import { GOV_LOCK_KEY } from '../db/tx';
import { seedEnvironment, SeedError, prepareSeedInput, type ResetCompletion } from '../seed';
import { abortIfStarted, type ResetContext } from './commands';
import { assertTeardownTarget, ResetRefused } from './guards';
import type { Blocker } from './quiescence';
import { HEARTBEAT_TTL_MS } from '../heartbeat';
// `reset teardown` (task 27.2, S6 amendment 1, design 8.2 and 8.4). It is the only destructive command, and the only one that uses the database-OWNER credential: the operator role has no
// privilege to drop anything, and gains none. The sequence is
//   1. the target guard (allow-list, never-list, exact confirmation) and the seed inputs are checked FIRST, before any connection that could change anything;
//   2. one owner transaction takes the governance lock exclusively, re-verifies the whole state (this database, MAINTENANCE, an export taken or skipped, no live server heartbeat, no active
//      lease) and only then runs `DROP SCHEMA pgg CASCADE`. If anything reappeared, the transaction rolls back and the reset aborts (R29.17);
//   3. the schema is migrated again (a new empty one), and the new environment is seeded with a NEW generation UUID (the digest key ID stays `dk-1`) whose first audit event records the reset.
// A schema drop, not a database drop: there is no window between a name check and a drop of a database that was swapped meanwhile, and the connection that checks is the one that drops.

export interface TeardownInput {
  ctx: ResetContext;
  database: string;
  confirmDatabase: string | undefined;
  seedConfigPath: string;
  env: NodeJS.ProcessEnv;
}
export interface TeardownResult {
  previousGeneration: string;
  generation: string;
  migrations: string[];
  exportState: 'EXPORTED' | 'EXPORT_SKIPPED';
}
/** Thrown when the old environment is gone but the new one is not complete. Nothing has been lost that was not already being destroyed; the message says how to finish. */
export class TeardownIncomplete extends Error {
  constructor(message: string, readonly step: 'migrate' | 'seed') {
    super(message);
    this.name = 'TeardownIncomplete';
  }
}

const SQL_ACTIVE_LEASES = 'select count(*)::int as n from pgg.dispatch_leases where released_at is null';

export async function resetTeardown(input: TeardownInput): Promise<TeardownResult> {
  const { ctx, database, env } = input;
  if (!ctx.operatorId) throw new ResetRefused('OPERATOR_ID_REQUIRED', 'PGG_OPERATOR_ID is required: every operator action is attributed to a named operator');
  assertTeardownTarget({ database, confirmDatabase: input.confirmDatabase, env });
  let seedInput: ReturnType<typeof prepareSeedInput>;
  try {
    seedInput = prepareSeedInput(input.seedConfigPath, env, ctx.operatorId);
  } catch (err) {
    if (err instanceof SeedError) throw new ResetRefused('SEED_INPUT_INVALID', `refused before anything was changed: ${err.message}`);
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new ResetRefused('SEED_INPUT_INVALID', 'refused before anything was changed: the seed configuration file cannot be read');
    throw err;
  }
  let ownerUrl: string;
  try {
    ownerUrl = dbUrl('pgg_owner', database, env);
  } catch (err) {
    throw new ResetRefused('OWNER_CREDENTIAL_REQUIRED', `refused: ${(err as Error).message}`);
  }

  let aborted: Blocker[] | null = null;
  let completion: ResetCompletion;
  let previousGeneration!: string;
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  try {
    await owner.query('BEGIN');
    await owner.query(`select set_config('lock_timeout', '30s', true), set_config('statement_timeout', '120s', true)`);
    // The connection is checked against the database it is really in, not the name that was typed.
    const here = (await owner.query<{ db: string }>('select current_database() as db')).rows[0]!.db;
    if (here !== database) throw new ResetRefused('TEARDOWN_TARGET_MISMATCH', 'refused: the connection is not in the database that was named');
    assertTeardownTarget({ database: here, confirmDatabase: input.confirmDatabase, env });
    await owner.query('select pg_advisory_xact_lock($1)', [GOV_LOCK_KEY]); // exclusive: nothing governed is in flight

    const state = (await owner.query<{ environment_generation: string; mode: string; reset_phase: string | null }>('select environment_generation, mode, reset_phase from pgg.system_state')).rows[0];
    if (!state) throw new ResetRefused('NOT_SEEDED', 'the environment is not seeded');
    previousGeneration = state.environment_generation;
    if (state.mode !== 'MAINTENANCE') throw new ResetRefused('NOT_IN_MAINTENANCE', 'the environment is in NORMAL mode; teardown needs a reset in progress');
    if (state.reset_phase !== 'EXPORTED' && state.reset_phase !== 'EXPORT_SKIPPED') {
      throw new ResetRefused('WRONG_PHASE', `teardown needs the reset phase to be EXPORTED or EXPORT_SKIPPED; it is ${state.reset_phase ?? 'none'}`, { phase: state.reset_phase });
    }
    // Quiescence, verified again immediately before the drop (R29.17).
    const blockers: Blocker[] = [];
    const hb = (await owner.query<{ id: string }>(`select instance_id::text as id from pgg.process_heartbeats where process = 'server' and heartbeat_at >= now() - make_interval(secs => $1)`, [HEARTBEAT_TTL_MS / 1000])).rows;
    for (const h of hb) blockers.push({ code: 'LIVE_SERVER_HEARTBEAT', detail: `server ${h.id} wrote a heartbeat within the last ${HEARTBEAT_TTL_MS / 1000}s` });
    const leases = (await owner.query<{ n: number }>(SQL_ACTIVE_LEASES)).rows[0]!.n;
    if (leases > 0) blockers.push({ code: 'ACTIVE_DISPATCH_LEASE', detail: `${leases} dispatch lease(s) are still unreleased` });
    if (blockers.length > 0) {
      aborted = blockers;
    } else {
      // What the new environment's first audit event will carry: the phases of THIS reset and what became of the export. The old audit history itself is destroyed by the drop.
      const events = (await owner.query<{ action: string; ts: Date; payload_summary: { sha256?: string; bytes?: number } }>(
        `select action, ts, payload_summary from pgg.audit_events
         where seq >= coalesce((select max(seq) from pgg.audit_events where action = 'ENVIRONMENT_RESET_STARTED'), 0) and action like 'ENVIRONMENT_RESET_%' order by seq`,
      )).rows;
      const exported = [...events].reverse().find((e) => e.action === 'ENVIRONMENT_RESET_EXPORTED');
      completion = {
        previousGeneration,
        exportState: state.reset_phase,
        exportSha256: state.reset_phase === 'EXPORTED' ? exported?.payload_summary.sha256 : undefined,
        exportBytes: state.reset_phase === 'EXPORTED' ? exported?.payload_summary.bytes : undefined,
        phaseHistory: events.map((e) => ({ action: e.action, at: e.ts.toISOString() })),
      };
      await owner.query('DROP SCHEMA pgg CASCADE');
      await owner.query('COMMIT');
    }
    if (aborted) await owner.query('ROLLBACK');
  } catch (err) {
    await owner.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await owner.end().catch(() => undefined);
  }
  if (aborted) {
    await abortIfStarted(ctx, 'TEARDOWN_RECHECK_FAILED', aborted);
    throw new ResetRefused('QUIESCENCE_LOST', 'Quiescence no longer holds immediately before the drop; nothing was dropped and the reset was aborted. Run `reset drain` again', aborted);
  }
  const targetUrl = dbUrl('pgg_owner', database, env);
  let migrations: string[];
  try {
    migrations = await migrateUp({
      ownerUrl: targetUrl,
      migrationsDir: MIGRATIONS_DIR,
      rolePasswords: { pgg_app: env.PGG_APP_PASSWORD, pgg_operator: env.PGG_OPERATOR_DB_PASSWORD },
    });
  } catch (err) {
    throw new TeardownIncomplete(`the old schema was dropped but the new one could not be migrated (${(err as Error).message}). Run \`migrate-cli up\` for ${database}, then \`operator seed --config ${input.seedConfigPath}\``, 'migrate');
  }
  const fresh = createDb(dbUrl('pgg_operator', database, env), { max: 2 });
  try {
    const { generation } = await seedEnvironment(fresh, { ...seedInput, reset: completion! });
    return { previousGeneration, generation, migrations, exportState: completion!.exportState };
  } catch (err) {
    throw new TeardownIncomplete(`the new schema was migrated but seeding failed (${(err as Error).message}). Run \`operator seed --config ${input.seedConfigPath}\`; that seed cannot write the reset-completion event, so record the reset yourself (previous generation ${previousGeneration}, export ${completion!.exportState})`, 'seed');
  } finally {
    await fresh.destroy();
  }
}
