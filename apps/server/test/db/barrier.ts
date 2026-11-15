// TEST-ONLY barrier driver. Nothing under src/ may import this file (an ESLint rule enforces it), so it can never reach a production
// artifact, and the server needs no hook for it: it wraps the Kysely PostgreSQL driver the same way faults.ts does, so the code under
// test runs unchanged against real PostgreSQL and real HTTP routes. It pauses ONE governed transaction at a chosen point, while that
// transaction really holds its governance lock, so races can be set up deterministically (C-03, C-03a, C-03b, C-04, C-08).
import { Kysely, PostgresDialect, PostgresDriver, type DatabaseConnection, type PostgresDialectConfig } from 'kysely';
import pg from 'pg';
import type { Db } from '../../src/db/pool';
import type { Database } from '../../src/db/types';

export type TxKind = 'shared' | 'exclusive';
export interface BarrierPlan {
  /** Which governed transaction to pause: the one holding SHARED L1 (execution paths) or EXCLUSIVE L1 (governance mutations). */
  kind: TxKind;
  /** Pause before the statement with this index (0-based, after BEGIN; index 0 is set_config, index 1 is the L1 lock), or before COMMIT. */
  before: number | 'commit';
  /** Optional: only pause a transaction that has issued a statement matching this (for example, one touching a given table). */
  when?: RegExp;
  /**
   * Optional: let this many governed transactions of `kind` start (and finish) before the plan applies, counted from `arm()`. Absent keeps the original meaning: the first
   * transaction of the kind that reaches the point. An execute now begins with the short T_start transaction (S5 repair of D3), so `skip: 1` aims at its commit point.
   */
  skip?: number;
}
export interface Armed {
  /** Resolves when the matching transaction is paused at the barrier. */
  reached: Promise<void>;
  /** Lets the paused transaction continue. */
  release: () => void;
  /** Rejects if it was never reached within `ms`, so a mis-aimed barrier fails the test instead of hanging it. */
  waitReached: (ms?: number) => Promise<void>;
}

class BarrierControl {
  plan: BarrierPlan | null = null;
  fired = false;
  resolveReached: () => void = () => {};
  gate: Promise<void> = Promise.resolve();
  openGate: () => void = () => {};
  /** Statement lists of the most recent transaction of each kind, for discovering how many steps a path has. */
  readonly lastStatements: Record<TxKind, string[]> = { shared: [], exclusive: [] };
  /** Governed transactions of the armed plan's kind that have started since `arm()` (used by `plan.skip`). */
  seen = 0;
  /** When set, rewrites the isolation level of every governed transaction at BEGIN (C-03c only). */
  forceIsolation: 'repeatable read' | 'serializable' | null = null;
}

function kindOf(stmts: string[]): TxKind | null {
  const lock = stmts.find((s) => /pg_advisory_xact_lock/.test(s));
  if (!lock) return null;
  return /pg_advisory_xact_lock_shared/.test(lock) ? 'shared' : 'exclusive';
}

class BarrierDriver extends PostgresDriver {
  readonly #tx = new WeakMap<object, { stmts: string[]; ordinal: number | undefined }>();
  constructor(config: PostgresDialectConfig, private readonly ctl: BarrierControl) {
    super(config);
  }
  override async acquireConnection(options?: Parameters<PostgresDriver['acquireConnection']>[0]): Promise<DatabaseConnection> {
    const real = await super.acquireConnection(options);
    const state = { stmts: [] as string[], ordinal: undefined as number | undefined };
    const ctl = this.ctl;
    const proxy: DatabaseConnection = new Proxy(real, {
      get(target, prop) {
        if (prop === 'executeQuery') {
          return async (q: { sql: string }) => {
            if (/^begin|^start transaction/i.test(q.sql)) {
              state.stmts = [];
              state.ordinal = undefined;
              if (ctl.forceIsolation && /isolation level/i.test(q.sql)) {
                return target.executeQuery({ ...(q as object), sql: `start transaction isolation level ${ctl.forceIsolation}` } as never);
              }
            } else if (!/^(commit|rollback)/i.test(q.sql)) {
              const idx = state.stmts.length;
              state.stmts.push(q.sql);
              const plan = ctl.plan;
              if (plan && state.ordinal === undefined && kindOf(state.stmts) === plan.kind) state.ordinal = ctl.seen++;
              if (plan && !ctl.fired && typeof plan.before === 'number' && idx === plan.before && kindOf(state.stmts) === plan.kind && (plan.skip === undefined || state.ordinal === plan.skip) && (!plan.when || plan.when.test(state.stmts.join('\n')))) {
                ctl.fired = true;
                ctl.resolveReached();
                await ctl.gate;
              }
              return target.executeQuery(q as never);
            }
            return target.executeQuery(q as never);
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    this.#tx.set(proxy, state);
    return proxy;
  }
  override async commitTransaction(connection: DatabaseConnection): Promise<void> {
    const state = this.#tx.get(connection);
    const ctl = this.ctl;
    if (state) {
      const kind = kindOf(state.stmts);
      if (kind) ctl.lastStatements[kind] = [...state.stmts];
      const plan = ctl.plan;
      if (plan && !ctl.fired && plan.before === 'commit' && kind === plan.kind && (plan.skip === undefined || state.ordinal === plan.skip) && (!plan.when || plan.when.test(state.stmts.join('\n')))) {
        ctl.fired = true;
        ctl.resolveReached();
        await ctl.gate;
      }
    }
    return super.commitTransaction(connection as never);
  }
}
class BarrierDialect extends PostgresDialect {
  constructor(private readonly cfg: PostgresDialectConfig, private readonly ctl: BarrierControl) {
    super(cfg);
  }
  override createDriver() {
    return new BarrierDriver(this.cfg, this.ctl);
  }
}

export interface BarrierDb {
  db: Db;
  /** Arms one barrier. Only the next matching transaction pauses. */
  arm: (plan: BarrierPlan) => Armed;
  disarm: () => void;
  /** The statements of the last committed governed transaction of this kind. */
  lastStatements: (kind: TxKind) => string[];
  forceIsolation: (level: 'repeatable read' | 'serializable' | null) => void;
}

export function createBarrierDb(connectionString: string, opts: { max?: number } = {}): BarrierDb {
  const ctl = new BarrierControl();
  const pool = new pg.Pool({ connectionString, max: opts.max ?? 20, connectionTimeoutMillis: 3000 });
  pool.on('error', () => {});
  const db = new Kysely<Database>({ dialect: new BarrierDialect({ pool }, ctl) });
  return {
    db,
    arm(plan) {
      ctl.plan = plan;
      ctl.fired = false;
      ctl.seen = 0;
      const reached = new Promise<void>((res) => {
        ctl.resolveReached = res;
      });
      ctl.gate = new Promise<void>((res) => {
        ctl.openGate = res;
      });
      const release = ctl.openGate;
      const waitReached = (ms = 5000) =>
        Promise.race([reached, new Promise<void>((_, rej) => setTimeout(() => rej(new Error(`barrier ${JSON.stringify({ ...plan, when: String(plan.when) })} was never reached`)), ms))]);
      return { reached, release, waitReached };
    },
    disarm() {
      ctl.plan = null;
      ctl.openGate();
    },
    lastStatements: (kind) => ctl.lastStatements[kind],
    forceIsolation(level) {
      ctl.forceIsolation = level;
    },
  };
}
