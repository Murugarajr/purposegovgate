# Environment reset and maintenance runbook

A reset replaces the demonstration environment with a fresh one: the same synthetic data, a **new environment generation**, and nothing from the old environment's records. It is an operator action, run from a shell on the host. No web page, Gateway call, tool or MCP request can start or perform it, and a test (`O-03`) checks that the route table has no reset or maintenance route.

**All data here is synthetic.** The reset is acceptable only for that reason, and it is not a retention, records-management or compliance capability.

## What you must know before you start

- **Pre-reset audit history does not survive teardown.** Teardown drops the whole `pgg` schema, which holds the audit events. The only record of the old environment afterwards is the export you took (a redacted summary, see below) and the first audit event of the new environment. There is no continuous or tamper-proof audit chain across a reset, and the export is not tamper-proof either: it is a file with a digest recorded in the old audit trail, which is then destroyed.
- **There is downtime.** From the moment the server is stopped for the drain until the new environment starts, the application is unavailable. Say so where visitors will see it (the README or a status page) before you begin.
- **A reset cannot recall anything already sent to a model provider and cannot make a provider stop.** An `OUTCOME_UNKNOWN` request is not proof the provider stopped processing. All a reset does is stop this environment from receiving or acting on the result.
- **The shared public demonstration is never reset by a schedule.** No cron job, scheduled task or deploy hook may run a reset. Every reset is an explicit operator command.
- **EX-1 and a reset.** Teardown re-seeds the same seed file, which registers the demonstration integration with its vendor, version and owner. The reset is not what resolves EX-1 (the seed content does), and an environment that was not re-seeded from this seed, such as an older `pgg_dev`, keeps whatever it had.
- **Teardown only works on a database the host has named.** The built-in target is the disposable `pgg_reset_check`. `pgg_dev`, `pgg_test`, `pgg_e2e`, `postgres`, `template0` and `template1` are refused even when listed. To reset another disposable database, the host's environment lists it in `PGG_RESET_ALLOWED_DATABASES`, and the operator types its exact name again in `--confirm-database`. For your local development database use `npm run db:reset:dev` (README), not this runbook.

## Variables

| Variable | Needed by | Notes |
|---|---|---|
| `PGG_OPERATOR_ID` | every command | a person's name; written to every audit event of the reset |
| `PGG_OPERATOR_DB_PASSWORD`, `PGG_DB_HOST`, `PGG_DB_PORT`, `PGG_DB_NAME` | every command | the operator role and the database it points at |
| `PGG_OWNER_PASSWORD` | `reset teardown` only | the database-owner credential, used for the drop and the migration. The operator role has no privilege to drop anything and gains none |
| `INTEGRATION_KEY`, `SEED_PASSWORD_*` | `reset teardown` only | to seed the new environment. Checked **before** anything is dropped, together with the seed file |
| `PGG_APP_PASSWORD` | `reset teardown` | re-applied to the application role after the migration, when set |
| `PGG_RESET_ALLOWED_DATABASES` | `reset teardown` only | comma-separated extra disposable database names |

Commands are run as `npm run -s operator -- <command>` (development) or in a one-off container as `docs/DEPLOY.md` describes. Exit code 0 means done, 1 means refused or failed (the message says whether anything changed), 2 means a usage error.

## The phases

```
NORMAL --reset start--> STARTED --reset drain--> QUIESCENT --reset export-----> EXPORTED ----+
                          ^   |                     |  \--reset skip-export--> EXPORT_SKIPPED -+--reset teardown--> NORMAL (new generation)
                          |   +---- timeout / Ctrl-C / failure / reset abort ---> ABORTED  (stays in MAINTENANCE)
                          +-------------------- reset drain (a new attempt) -------------+
```

Every transition is one transaction under the exclusive governance lock that also writes its audit event with your `PGG_OPERATOR_ID`. If the audit event cannot be written the transition does not happen. A command that is out of order is refused and changes nothing.

## Steps

1. **Announce the downtime.** Decide whether you want an export (recommended) or will skip it.
2. **`reset start`.** The environment enters MAINTENANCE and the phase becomes STARTED. New work is refused from this moment (see "What MAINTENANCE does").
3. **Stop the server, then the agent.** Quiescence needs no live server. The agent holds no database access and writes no heartbeat; stopping it is your step. A clean server stop removes its heartbeat row at once; a crashed server's row stops counting after 20 seconds.
4. **`reset drain [--timeout 90]`.** It waits, under the exclusive governance lock, until all of these hold: the mode is MAINTENANCE, no server has a heartbeat newer than 20 seconds, and no dispatch lease is active (a lease is active until it is released; there is no lease timeout). On success the phase is QUIESCENT. On timeout (default 90 seconds) or Ctrl-C the reset is **aborted**, the blockers are listed and recorded, and the environment stays in MAINTENANCE.
   - *A lease left active by a stopped server.* The command line marks no request unknown itself. Start the server again: it comes up in MAINTENANCE, and its dispatch sweeper records `OUTCOME_UNKNOWN` for a call that is overdue (the model timeout plus 15 seconds). Wait for that, stop the server, and drain again.
5. **`reset export --out <path>`** or **`reset skip-export --confirm "SKIP EXPORT"`.**
   - The export is a redacted `reset-export/1` summary, written once, mode 0600, to a **new** file in an **existing** directory that is outside the repository, outside the web root, outside any git working tree and not writable by everyone. Nothing is ever overwritten. A path that is refused changes nothing.
   - It lists each request with its status, outcome label (a `DISPATCHED` request is marked "unrecorded outcome", `OUTCOME_UNKNOWN` as "unknown outcome"), attempts, decisions, approval tasks and whether a receipt exists, and the audit events **without their payloads**. It holds no Material Parameters, request digests, stored model output, requester references, idempotency keys, sessions or credentials. It is **not** a set of evidence bundles: the operator role cannot read model output, and that is deliberate.
   - A failure after the path is accepted (a write error, Quiescence lost) **aborts** the reset. Drain again, then export again or skip explicitly. Skipping needs the exact phrase and Quiescence.
   - The audit event records the file's SHA-256 and size, not its location.
6. **`reset teardown --config config/governance.seed.json --confirm-database <exact name>`.** In one owner transaction under the exclusive lock it re-verifies everything: this is the database you named and the allow-list permits, the phase is EXPORTED or EXPORT_SKIPPED, no server heartbeat and no active lease reappeared. If anything did, nothing is dropped and the reset aborts. Then it drops and recreates the `pgg` schema, migrates, and seeds with a **new generation UUID** (the digest key ID stays `dk-1`; no key is rotated). The new environment's first audit event is `ENVIRONMENT_RESET_COMPLETED`, recording the new and previous generation, your identity, the UTC time, whether an export was taken or skipped, its digest if taken, and the phases of this reset. The second is the usual `ENVIRONMENT_SEEDED`.
7. **Start the server and the agent.** The new environment is NORMAL. A request that carries the old generation gets `ENVIRONMENT_GENERATION_MISMATCH`. A requester reference or a session from the old environment is **unknown** after teardown, because the database that stored it is gone: a lookup with a reference is a 401 `requester_session_invalid`, an intake with one is recorded as incomplete and evaluated for nothing, and a session cookie is a 401. **`ENVIRONMENT_GENERATION_MISMATCH` applies to a generation supplied in a request body.**
8. **Check.** `reset status` shows NORMAL and the new generation; sign in as a demo account.
9. **Delete the export** when it is no longer needed.

If `teardown` reports **INCOMPLETE** (the schema was dropped but migration or seeding then failed), the old environment is already gone. Fix the cause, then run the migration for that database (`npm run db:migrate` with `PGG_DB_NAME` set to it) and `operator seed --config config/governance.seed.json`. That plain seed cannot write the reset-completion event, so record the reset yourself with the previous generation and the export state that the failure message printed.

## What MAINTENANCE does

MAINTENANCE is a database state, so it survives a restart: a server that starts while it is set comes up with a banner on every page ("the environment is in maintenance"; the sign-in page has none) and in the same restricted posture.

| Allowed | Refused with `ENVIRONMENT_RESET_IN_PROGRESS` |
|---|---|
| read-only views and status queries; login and logout; the read API (it may record `last_used_at`); the audit events the system must write; the server's heartbeat; recording a hosted result that arrives; the dispatch sweeper's `OUTCOME_UNKNOWN` recording; the operator commands | a new Action Request; an approval decision; every governance change (including an alert status change and a monitoring configuration edit); starting or committing an execution; an output release; an evidence export; the demo console's requester sessions; the **expiry sweeper** (kept stopped as a deliberate safety choice, because expiry changes governed state; R29.22 permits the sweeper in maintenance but does not require it); the monitor scan |

Operator credential commands follow the same rule: `issue-integration-key`, `mcp-token issue` and `mcp-token revoke` are refused; `mcp-token list` (read-only) and `revoke-integration-key` (protective) still work.

## After an abort

The System stays in MAINTENANCE. Inspect with `maintenance inspect`: the checklist, the requests with no recorded outcome, results awaiting release, the phase history of this reset and the last audit events. Then either:

- **Try again:** `reset drain` starts a new attempt from ABORTED in the same maintenance period; or
- **Return to service:** `maintenance exit --confirm "EXIT MAINTENANCE"` sets NORMAL and records it. **Nothing restarts, replays or releases**: an `AUTHORIZED` request waits for an explicit execute, a stored result waits for an explicit release with its fresh authorization check, an overdue `DISPATCHED` request is resolved by the sweeper and never sent again, and expired or invalidated approvals stay that way.

`reset abort` cancels a reset in progress by choice. Ctrl-C during `start`, `drain`, `export` or `skip-export` aborts it too. Ctrl-C is ignored during the drop itself, because a half-run teardown is worse than a finished one.

## Handling the export safely

Treat it as internal governance evidence even though it is synthetic and redacted.

- Keep it outside the repository, in a directory only you can read and write. Never in a directory the web server serves.
- Never upload it to a public place: not the public demo host, an issue tracker, a chat, or the submission video.
- Give access only to people who need it, and delete it when it is no longer needed.

## What was verified

The sequence above was run as real processes against the disposable `pgg_reset_check` database by test `O-02` (command line): start, status, drain, export (refused paths, 0600 file), refused teardowns, teardown, new generation, inspect, Ctrl-C during drain, exit. Tests `O-01`, `O-02`, `P-06` and `H-07` cover the phases, the drain timeout with a live server and an in-flight hosted call, export failure and skip, Quiescence lost before export and before the drop, the new first audit event, and old-generation traffic. **Not verified:** a reset of a database other than `pgg_reset_check`, a reset on a deployed host, and a reset with the container image (it has not been built, `docs/DEPLOY.md`).
