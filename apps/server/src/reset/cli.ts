import { fileURLToPath } from 'node:url';
import { dbUrl } from '../config/db-urls';
import { createDb, type Db } from '../db/pool';
import {
  EXIT_MAINTENANCE_PHRASE,
  SKIP_EXPORT_PHRASE,
  abortIfStarted,
  maintenanceExit,
  maintenanceInspect,
  resetAbort,
  resetDrain,
  resetExport,
  resetSkipExport,
  resetStart,
  resetStatus,
  DEFAULT_DRAIN_TIMEOUT_MS,
  type ResetContext,
} from './commands';
import { ResetRefused } from './guards';
import { formatChecklist } from './quiescence';
import { resetTeardown, TeardownIncomplete } from './teardown';
// Argument parsing and printing for `operator reset ...` and `operator maintenance ...` (task 27.2). It runs on the host with shell access, holds the OPERATOR database credential (and the owner
// credential only inside `reset teardown`), opens no listener, and prints no secret: identifiers, counts, phases and refusals only.

export const RESET_USAGE = [
  'operator reset start',
  'operator reset status',
  `operator reset drain [--timeout <seconds>]        (default ${DEFAULT_DRAIN_TIMEOUT_MS / 1000}s; a timeout aborts the reset and stays in MAINTENANCE)`,
  'operator reset export --out <path>                 (a new file outside the repository and the web root)',
  `operator reset skip-export --confirm "${SKIP_EXPORT_PHRASE}"`,
  'operator reset teardown --config <seed file> --confirm-database <exact database name>',
  'operator reset abort',
  'operator maintenance inspect',
  `operator maintenance exit --confirm "${EXIT_MAINTENANCE_PHRASE}"`,
].join('\n  ');

const flag = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const say = (...lines: string[]) => { for (const l of lines) console.log(l); };
const fail = (msg: string) => console.error(msg);

function open(env: NodeJS.ProcessEnv): { db: Db; database: string } {
  const database = env.PGG_DB_NAME ?? 'pgg_dev';
  return { db: createDb(dbUrl('pgg_operator', database, env), { max: 2 }), database };
}

/**
 * Runs one reset or maintenance command and returns the process exit code: 0 done, 1 refused or failed (the message says what and whether anything changed), 2 usage.
 * Ctrl-C after `reset start` aborts the reset (R29.24); during the drop itself it is ignored, because a half-run teardown is worse than a finished one.
 */
export async function runResetCommand(group: 'reset' | 'maintenance', args: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const [sub, ...rest] = args;
  const known = group === 'reset' ? ['start', 'status', 'drain', 'export', 'skip-export', 'teardown', 'abort'] : ['inspect', 'exit'];
  if (!sub || !known.includes(sub)) {
    fail(`usage:\n  ${RESET_USAGE}`);
    return 2;
  }
  const operatorId = env.PGG_OPERATOR_ID ?? '';
  if (!operatorId) {
    fail('PGG_OPERATOR_ID is required: every operator action is attributed to a named operator');
    return 2;
  }
  let opened: { db: Db; database: string };
  try {
    opened = open(env);
  } catch (err) {
    fail(`refused: ${(err as Error).message}`);
    return 1;
  }
  const ctx: ResetContext = { db: opened.db, operatorId };
  const controller = new AbortController();
  let dropping = false;
  const onSigint = () => {
    if (dropping) {
      fail('interrupt ignored: the schema is being replaced and must finish');
      return;
    }
    controller.abort();
    fail('interrupted: aborting the reset (the System stays in MAINTENANCE)');
  };
  process.on('SIGINT', onSigint);
  try {
    if (group === 'maintenance') {
      if (sub === 'inspect') {
        const r = await maintenanceInspect(opened.db);
        say(...formatChecklist(r.checklist));
        say(`reset history since the last start (${r.history.length}):`, ...r.history.map((h) => `  #${h.seq} ${h.at.toISOString()} ${h.action} by ${h.actor}`));
        say(`requests with no recorded outcome (DISPATCHED or OUTCOME_UNKNOWN): ${r.unrecordedOutcomes.length}`, ...r.unrecordedOutcomes.map((u) => `  ${u.requestId} ${u.status} created ${u.createdAt.toISOString()}`));
        say(`results awaiting release: ${r.pendingRelease.length}`, ...r.pendingRelease.map((u) => `  ${u.requestId} created ${u.createdAt.toISOString()}`));
        say('last audit events:', ...r.recentAudit.map((e) => `  #${e.seq} ${e.at.toISOString()} ${e.action} (${e.resourceType}) by ${e.actor}`));
        return 0;
      }
      const out = await maintenanceExit(ctx, flag(rest, '--confirm'));
      say(`left MAINTENANCE (reset phase was ${out.fromPhase ?? 'none'}). The environment is NORMAL. Nothing was restarted, replayed or released: an AUTHORIZED request needs an explicit execute and a stored result needs an explicit release.`);
      return 0;
    }
    switch (sub) {
      case 'start': {
        const r = await resetStart(ctx);
        say(`reset started for generation ${r.generation}. The environment is in MAINTENANCE; new work is refused. Next: stop the server, then \`reset drain\`.`);
        return 0;
      }
      case 'status': {
        const r = await resetStatus(opened.db);
        say(...formatChecklist(r.checklist), `history (${r.history.length}):`, ...r.history.map((h) => `  #${h.seq} ${h.at.toISOString()} ${h.action} by ${h.actor}`));
        return 0;
      }
      case 'drain': {
        const t = flag(rest, '--timeout');
        const seconds = t === undefined ? DEFAULT_DRAIN_TIMEOUT_MS / 1000 : Number(t);
        if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) {
          fail('--timeout must be a number of seconds between 1 and 3600');
          return 2;
        }
        const r = await resetDrain(ctx, { timeoutMs: seconds * 1000, signal: controller.signal });
        if (r.outcome === 'QUIESCENT') {
          say('Quiescent: the server is stopped and no dispatch lease is active. Next: `reset export --out <path>` or `reset skip-export`.', ...formatChecklist(r.checklist));
          return 0;
        }
        fail(`drain ${r.reason === 'DRAIN_TIMEOUT' ? 'timed out' : 'was interrupted'}: the reset is ABORTED and the System stays in MAINTENANCE.`);
        for (const b of r.blockers) fail(`  blocker ${b.code}: ${b.detail}`);
        fail('Run `maintenance inspect`, fix the blockers, then `reset drain` again, or `maintenance exit` to return to service.');
        return 1;
      }
      case 'export': {
        const r = await resetExport(ctx, { out: flag(rest, '--out') ?? '', roots: { repoRoot: REPO_ROOT, webRoots: [`${REPO_ROOT}apps/web`, ...(env.WEB_ROOT ? [env.WEB_ROOT] : [])] }, signal: controller.signal });
        say(`export written (${r.requests} requests, ${r.auditEvents} audit events, ${r.bytes} bytes, sha256 ${r.sha256}).`,
          'It is a redacted summary, mode 0600. Keep it where only you can read it, do not upload or commit it, and delete it when it is no longer needed. Audit history before the reset does not survive teardown.');
        return 0;
      }
      case 'skip-export':
        await resetSkipExport(ctx, flag(rest, '--confirm'));
        say('export skipped and recorded. Pre-reset audit history will not survive teardown. Next: `reset teardown`.');
        return 0;
      case 'abort': {
        const r = await resetAbort(ctx, 'OPERATOR_ABORT');
        say(`reset aborted (was ${r.fromPhase}). The System stays in MAINTENANCE. Run \`reset drain\` to try again or \`maintenance exit\` to return to service.`);
        return 0;
      }
      case 'teardown': {
        const config = flag(rest, '--config');
        if (!config) {
          fail('reset teardown requires --config <seed file> and --confirm-database <name>');
          return 2;
        }
        await opened.db.destroy();
        dropping = true;
        const fresh = open(env);
        try {
          const r = await resetTeardown({ ctx: { db: fresh.db, operatorId }, database: opened.database, confirmDatabase: flag(rest, '--confirm-database'), seedConfigPath: config, env });
          say(`teardown complete for ${opened.database}: previous generation ${r.previousGeneration}, new generation ${r.generation} (digest key ID unchanged). Export: ${r.exportState === 'EXPORTED' ? 'taken' : 'skipped'}.`,
            `migrations applied: ${r.migrations.length}. The new environment is NORMAL. Start the server. Requests and requester references of the old generation are refused (ENVIRONMENT_GENERATION_MISMATCH); old sessions no longer exist.`,
            'Pre-reset audit history did not survive; the first audit event of the new environment is ENVIRONMENT_RESET_COMPLETED.');
          return 0;
        } finally {
          dropping = false;
          await fresh.db.destroy().catch(() => undefined);
        }
      }
    }
    return 2;
  } catch (err) {
    if (err instanceof ResetRefused) {
      fail(`${group} ${sub} refused (${err.code}): ${err.message}`);
      const blockers = (err.detail as { code: string; detail: string }[] | undefined);
      if (Array.isArray(blockers)) for (const b of blockers) fail(`  blocker ${b.code}: ${b.detail}`);
      return 1;
    }
    if (err instanceof TeardownIncomplete) {
      fail(`teardown INCOMPLETE at ${err.step}: ${err.message}`);
      return 1;
    }
    throw err;
  } finally {
    process.off('SIGINT', onSigint);
    // A Ctrl-C after `reset start` leaves the reset aborted, never half-started (R29.24).
    if (controller.signal.aborted && group === 'reset' && ['start', 'drain', 'export', 'skip-export'].includes(sub)) await abortIfStarted(ctx, 'OPERATOR_INTERRUPTED').catch(() => false);
    await opened.db.destroy().catch(() => undefined);
  }
}
