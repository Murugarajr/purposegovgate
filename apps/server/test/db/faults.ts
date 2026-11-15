// TEST-ONLY fault injection. Nothing under src/ may import this file (an ESLint rule enforces it), so it can never reach a
// production artifact. It wraps the Kysely PostgreSQL driver, so the code under test runs unchanged against real PostgreSQL.
import { PostgresDialect, PostgresDriver, Kysely, type DatabaseConnection, type PostgresDialectConfig } from 'kysely';
import pg from 'pg';
import type { Database } from '../../src/db/types';
import type { Db } from '../../src/db/pool';

export type FaultPlan =
  /** The real COMMIT runs and succeeds, then the caller sees a connection error: committed but the response was lost (K-02). */
  | { kind: 'dropResponseAfterCommit'; when: RegExp }
  /**
   * The caller sees a connection error at COMMIT, but the transaction is kept open and the real COMMIT is only forwarded
   * after `ms`. The outcome cannot be resolved until then (a missing row is not proof of rollback).
   */
  | { kind: 'delayCommit'; when: RegExp; ms: number; /** When given, the real COMMIT is forwarded when this settles, not after `ms`: no wall-clock margin. */ holdUntil?: Promise<void> }
  /** COMMIT is never forwarded to PostgreSQL: `onBlocked` fires right before it would be, and the call then hangs forever (K-01). */
  | { kind: 'blockBeforeCommit'; when: RegExp; onBlocked: () => void }
  /** A statement fails with the given SQLSTATE before it reaches PostgreSQL (R-02: serialization failure and the like). */
  | { kind: 'failStatement'; when: RegExp; code: string; /** Fail this many matching statements (default 1). */ times?: number }
  /**
   * The first matching statement after `hold.arm()` is paused BEFORE it reaches PostgreSQL until `hold.release()`. The transaction it belongs to has already begun, so its
   * `now()` is fixed while it waits: this places another transaction's whole life between a transaction's BEGIN and its first lock (the price-attribution boundary, M-05).
   */
  | { kind: 'holdStatement'; when: RegExp; hold: StatementHold };

export interface StatementHold {
  armed: boolean;
  /** Matching statements that pass before the next one is held (0 holds the first). */
  skip: number;
  /** Settles when a statement is being held. Replaced by every `arm()`. */
  engaged: Promise<void>;
  releasePromise: Promise<void>;
  arm(skip?: number): void;
  release(): void;
  engage(): Promise<void>;
}
export function createStatementHold(): StatementHold {
  let onEngaged: () => void = () => {};
  let onRelease: () => void = () => {};
  const hold: StatementHold = {
    armed: false,
    skip: 0,
    engaged: Promise.resolve(),
    releasePromise: Promise.resolve(),
    arm(skip = 0) {
      hold.armed = true;
      hold.skip = skip;
      hold.engaged = new Promise<void>((r) => { onEngaged = r; });
      hold.releasePromise = new Promise<void>((r) => { onRelease = r; });
    },
    release() { onRelease(); },
    async engage() {
      hold.armed = false;
      onEngaged();
      await hold.releasePromise;
    },
  };
  return hold;
}

interface Tracked {
  stmts: string[];
  delayed: boolean;
}

class FaultDriver extends PostgresDriver {
  readonly #tracked = new WeakMap<object, Tracked>();
  #fired = false;
  #failures = 0;
  constructor(config: PostgresDialectConfig, private readonly plan: FaultPlan) {
    super(config);
  }

  override async acquireConnection(options?: Parameters<PostgresDriver['acquireConnection']>[0]): Promise<DatabaseConnection> {
    const real = await super.acquireConnection(options);
    const state: Tracked = { stmts: [], delayed: false };
    const plan = this.plan;
    const fired = () => this.#fired;
    const countFailure = () => (this.#failures < (plan.kind === 'failStatement' ? plan.times ?? 1 : 1) ? ++this.#failures > 0 : false);
    const markFired = () => {
      this.#fired = true;
    };
    const proxy: DatabaseConnection = new Proxy(real, {
      get(target, prop) {
        if (prop === 'executeQuery') {
          return async (q: { sql: string }) => {
            if (/^begin|^start transaction/i.test(q.sql)) state.stmts = [];
            else state.stmts.push(q.sql);
            if (plan.kind === 'holdStatement' && plan.hold.armed && plan.when.test(q.sql)) {
              if (plan.hold.skip > 0) plan.hold.skip -= 1;
              else await plan.hold.engage();
            }
            if (plan.kind === 'failStatement' && plan.when.test(q.sql) && (plan.times ? countFailure() : !fired())) {
              markFired();
              throw Object.assign(new Error('injected failure'), { code: plan.code });
            }
            return target.executeQuery(q as never);
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    this.#tracked.set(proxy, state);
    return proxy;
  }

  override async commitTransaction(connection: DatabaseConnection): Promise<void> {
    const state = this.#tracked.get(connection)!;
    const plan = this.plan;
    const hit = plan.kind !== 'failStatement' && plan.kind !== 'holdStatement' && !this.#fired && plan.when.test(state.stmts.join('\n'));
    if (!hit) return super.commitTransaction(connection as never);
    this.#fired = true;
    if (plan.kind === 'dropResponseAfterCommit') {
      await super.commitTransaction(connection as never);
      throw Object.assign(new Error('connection reset after commit (injected)'), { code: 'ECONNRESET' });
    }
    if (plan.kind === 'blockBeforeCommit') {
      plan.onBlocked();
      await new Promise<never>(() => {}); // the COMMIT message is never sent
    }
    if (plan.kind === 'delayCommit') {
      state.delayed = true;
      const forward = () => void super.commitTransaction(connection as never).finally(() => super.releaseConnection(connection as never));
      if (plan.holdUntil) void plan.holdUntil.then(forward, forward);
      else setTimeout(forward, plan.ms);
      throw Object.assign(new Error('connection reset at commit (injected)'), { code: 'ECONNRESET' });
    }
  }

  override async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    if (this.#tracked.get(connection)?.delayed) return; // the server-side transaction is still open, as after a network failure
    return super.rollbackTransaction(connection as never);
  }

  override async releaseConnection(connection: DatabaseConnection): Promise<void> {
    if (this.#tracked.get(connection)?.delayed) return; // released only after the delayed COMMIT has run
    return super.releaseConnection(connection as never);
  }
}

class FaultDialect extends PostgresDialect {
  constructor(private readonly cfg: PostgresDialectConfig, private readonly plan: FaultPlan) {
    super(cfg);
  }
  override createDriver() {
    return new FaultDriver(this.cfg, this.plan);
  }
}

/** A Kysely instance against `connectionString` that injects one fault according to `plan`. The caller destroys it. */
export function createFaultDb(connectionString: string, plan: FaultPlan, opts: { max?: number; applicationName?: string } = {}): Db {
  const pool = new pg.Pool({ connectionString, max: opts.max ?? 10, connectionTimeoutMillis: 3000, application_name: opts.applicationName });
  pool.on('error', () => {});
  return new Kysely<Database>({ dialect: new FaultDialect({ pool }, plan) });
}
