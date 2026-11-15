# PurposeGovGate

**Agent Action → Governance Gate.** Let agents work. Make humans accountable for what matters.

An AI agent never touches data directly. Every action goes through a gateway that checks it against registered purposes, permissions and policy, records the decision in an append-only audit trail, and only then lets it run.

> **Status: slice S2 (refund approval, atomic local effect and receipts) is accepted with the documented limits below.** S1 (allowed read, denied read, idempotent intake, audit timeline) was accepted earlier with the same kind of limits. **Slice S3 is accepted (checkpoint 16) with its linked exceptions. Slice S4 (hosted drafting, unknown outcomes, authorized release and the outbox) is implemented and awaiting review (checkpoint 21).** Monitoring, MCP and reset are later slices. See `.kiro/specs/purposegovgate-mvp/tasks.md`.

All data is synthetic. By default and in every automated test, the "hosted model" is a deterministic fake that makes no network call. Nothing here calls a real AI provider, a cloud service or a paid resource unless a person deliberately configures one (not authorized for this build). License: not chosen yet.

## What it does

**S1**
- Sign in as a demo account, then talk to a scripted, local agent (`SupportRefundAgent v1.0`).
- "Answer ticket TCK-1042" is allowed: the gateway reads the synthetic ticket and returns only the permitted fields.
- "Look up the HR record for EMP-001" is denied (`DATASET_ACCESS_NOT_APPROVED`). Nothing from that dataset is returned or stored in the audit trail.
- Every request has an audit timeline. Retrying with the same idempotency key resolves to the original; the same key with different parameters is rejected.

**S2: the refund flow, with separate people**
1. `demo-requester` says "New refund £12.50 for TCK-1042". (A plain "Refund £12.50 for TCK-1042" makes the agent ask whether it is new, and sends nothing: see the S2 limits.) The gateway returns REQUIRE_APPROVAL and creates one approval task for the Business Owner. Nothing runs.
2. `demo-requester` cannot approve it (`REQUESTER_CANNOT_APPROVE`), in the UI or through the API.
3. `demo-business-owner` opens **Approvals**, sees the redacted parameters and the request digest, and approves.
4. `demo-requester` says "Check my refund". The agent sees the request is approved and calls `execute`. The commit point re-checks everything against current state, consumes the approval, writes **one** row to `refund_requests_demo`, and records the evidence, all in one transaction.
5. The agent shows the minimal receipt (request ID, outcome reference, operation type, completion time and status, target ticket: no amount). Retrying the same request returns the same receipt after a fresh authorization check, and never applies the refund again. A status lookup never returns a receipt.
6. `demo-auditor` opens the timeline and exports the evidence bundle (`evidence-bundle/1`, redacted, labeled as an internal governance record).

If a requester has several refunds waiting, "Check my refund" asks which one ("check refund 2", or "check my refund for TCK-1042"). Pending refunds are remembered by the agent in memory only (see the limits below).

**S3: governance changes (the Governance tab)**
1. `demo-requester` says "New refund £6.00 for TCK-1046". It waits for the Business Owner.
2. `demo-admin` opens **Governance**, enters a reason for `SupportRefundAgent v1.0` and presses **Suspend**. The request is denied at once with `AGENT_NOT_ACTIVE`, its task and approval are invalidated, and every one of these changes is in one transaction with its audit events.
3. `demo-admin` presses **Resume**. The agent is ACTIVE again. The denied request is **not** revived: a new request, and a new approval, are needed.
4. `demo-business-owner` can only ask: **Suspension requests** has no effect until `demo-admin` or `demo-security-owner` applies it.
5. `demo-admin` can reassign an owner (pending tasks that needed that role are invalidated), revoke a Permission, and edit the governance document under **Configuration** (load, preview the difference, apply with a reason). A change that would lower a CRITICAL risk tier is never applied there: it becomes a proposal that a different Reviewer (`demo-reviewer`) approves or rejects, bound to the digest shown.
6. If the effect of a change on a request cannot be determined, the request is **blocked pending review**. `demo-reviewer`, `demo-admin` or `demo-security-owner` can re-evaluate it or invalidate it. **There is no control that releases it.**
7. An approval that has reached its expiry time but has not been recorded yet shows "Expiry time reached; recording pending" beside its recorded status. That label is display only. The sweeper (every 15 seconds) records the expiry.

## Prerequisites

- Node 22 or newer (`.nvmrc` pins 22; developed on Node 24).
- PostgreSQL 16 or newer binaries (`initdb`, `pg_ctl`) on your PATH, **or** Docker. No Python.
- The project uses its **own** PostgreSQL cluster on port **55432**. It does not touch any PostgreSQL already running on your machine (usually port 5432).

## Quick start

```sh
npm ci
npm run gen:secrets                 # writes .env with random local secrets (git-ignored, never printed)
node scripts/db-local.mjs init      # creates the project-local cluster in .local/pg
node scripts/db-local.mjs start
npm run db:create                   # creates the pgg_dev database
npm run db:migrate
npm run seed                        # loads the synthetic demo data
npm run dev                         # builds the web app, starts the agent and the server
```

Open **http://localhost:4000** (use `localhost`, not `127.0.0.1`: the Origin check allows exactly the origins listed in `PUBLIC_ORIGINS`). Sign in as `demo-requester`. The password is the value of `SEED_PASSWORD_DEMO_REQUESTER` in your `.env`. Stop everything with Ctrl+C, and stop the database with `node scripts/db-local.mjs stop`.

**Docker instead of the local cluster:** `docker compose up -d db` replaces the `db-local.mjs init` and `start` steps. Run one or the other, not both, because both use port 55432. The compose file has not been verified yet.

### Environment variables

`npm run gen:secrets` writes `.env` from `.env.example` with random values. Values are never printed. In local development every process loads the whole `.env`, so the server's environment holds all of these, but its code reads only the application credential (a unit test checks this). Production deployments should give each process only what it uses. If a required secret is missing or too short, the server, agent and seed command stop at startup and name the variable (never its value).

| Variable | Used by | Purpose |
| --- | --- | --- |
| `PGG_OWNER_PASSWORD` | migrations, `db:create`, tests | `pgg_owner` cluster superuser. Server and agent code never read it |
| `PGG_APP_PASSWORD` | server | `pgg_app`, the least-privilege application role |
| `PGG_OPERATOR_DB_PASSWORD` | `npm run seed`, `npm run operator` | `pgg_operator`, the operator CLI role. Server code never reads it |
| `PGG_OPERATOR_ID` | `npm run seed`, `npm run operator` | operator name written to the first audit event |
| `PGG_DB_HOST`, `PGG_DB_PORT`, `PGG_DB_NAME` | all | non-secret database location (default `127.0.0.1:55432`, `pgg_dev`) |
| `INTEGRATION_KEY` | agent, seed | the agent runtime's gateway credential (stored only as a hash) |
| `AGENT_INBOUND_KEY` | server, agent | authenticates the server's calls to the agent |
| `DIGEST_KEY`, `SESSION_SECRET` | server | request digests and session identifiers (HMAC) |
| `REQUESTER_HANDLE_SECRET` | server only | keys the requester handle sent to the agent. Correlation only, never an authorization token. The agent receives handles, not this key |
| `SEED_PASSWORD_DEMO_*` | seed | one password per demo account |
| `PUBLIC_ORIGINS`, `SERVER_PORT`, `AGENT_PORT`, `AGENT_URL` | server, agent | non-secret addresses |
| `DATABASE_URL` | server (optional) | overrides the application connection only |
| `PGG_MODEL_TIMEOUT_MS` | server | the one provider call's timeout (default 30000 ms) |
| `MODEL_BASE_URL`, `MODEL_NAME`, `MODEL_API_KEY` | server only | **leave empty**: the server then uses the deterministic fake provider. A live endpoint is the optional task 20 and is not implemented or authorized. Chosen by server configuration only, never by a request |

### Demo accounts

Usernames only. Passwords are generated into `.env`.

| Username | Role |
| --- | --- |
| `demo-requester` | no special role; sees only their own requests |
| `demo-admin` | Administrator |
| `demo-reviewer` | Reviewer |
| `demo-auditor` | Auditor |
| `demo-business-owner`, `demo-data-owner`, `demo-security-owner`, `demo-legal-owner` | the four owner roles |

## Tests

```sh
npm run lint && npm run typecheck
npm test                  # unit tests (no database)
npm run test:db           # server integration tests against a separate database, pgg_test (includes child-process crash and real lock-contention tests)
npx playwright install chromium   # once
npm run test:e2e          # browser tests against a separate stack and database, pgg_e2e
npm run check:secrets
npm run check:mcp-deps    # apps/mcp must not reach a database driver (also checked in CI)
npm run check:test-code   # no production source imports test-only code, and no build output contains a test implementation
```

Databases are kept apart: `pgg_dev` is yours, `pgg_test` is recreated by `test:db`, and `pgg_e2e` is recreated by `test:e2e`. Test helpers refuse to reset any other database name. `npm run ci:local` runs the whole CI sequence.

## Layout

| Path | Purpose |
| --- | --- |
| `packages/core` | Policy engine, schemas, reason codes, digest, redaction (pure, no I/O) |
| `apps/server` | Gateway (`/gw/v1`), human API (`/api/v1`), audit, intake, migrations CLI |
| `apps/agent` | Deterministic demo agent. No database access |
| `apps/web` | React single-page app (login, demo console, requests, audit timeline) |
| `apps/mcp` | Placeholder for a later slice |
| `db/migrations` | SQL migrations (up and down) |
| `config/governance.seed.json` | Synthetic governance configuration and fixtures |
| `e2e` | Playwright tests |

## Hosted drafting, unknown outcomes and release (S4)
The agent asks for a draft reply to a ticket. The agent never calls a model: the governance **server** makes the call, as a governed Hosted Model Operation.

**Try it** (after `npm run seed`, with the agent and server running): sign in as `demo-requester`, then
1. "Draft a reply for TCK-1042". The agent reads the ticket through the governed read, then the server reserves, makes **one** call to the (fake) provider, stores the result and releases it. The preview shows **"AI-generated draft. Requires human review before sending."**. "Show again" returns the same stored text and never calls the model again.
2. "Publish the draft". Publishing needs the Business Owner's approval of exactly this text (Approvals). After approval, "check my publication" writes one **synthetic, undelivered** row to the outbox (Outbox). Nothing is sent anywhere.
3. Open Requests: the hosted state is shown (`in flight`, `completed, pending release`, `released`, `failed`, `outcome unknown`, `withheld`).

**How a hosted call is bounded**
- The request, its Decision, the intent record and the **Dispatch Reservation** commit in ONE transaction **before anything is sent**. Only the handler that saw that COMMIT acknowledged makes the one provider call, **outside every transaction and lock**. A retry, a status lookup, a release, the sweeper and a reconciliation after an uncertain COMMIT can never call the provider.
- The outcome is recorded in a separate transaction (a small finite number of attempts, idempotent by the durable dispatch attempt ID). If the call times out, the process dies or the result cannot be recorded, the request is **OUTCOME_UNKNOWN** (the dispatch sweeper marks it after the model timeout plus 15 s). It is never sent again. A result that arrives after that is kept only as sanitized evidence and is **never released**.
- Output reaches a caller only through an **Output Release Request** (`POST /gw/v1/actions/{id}/release`, or the Requester's own preview `POST /api/v1/requests/{id}/release`). Every request re-authenticates and runs a fresh authorization recheck, writes its Re-evaluation Record and audit event **before** any output is returned, and sends `Cache-Control: no-store`. Output is never in a status lookup, a matching retry, an audit event, an export or an MCP response.
- **The first-versus-later asymmetry (behavior 2).** "First release" is the request's own status: `RESULT_RECORDED` until a release succeeds or is permanently withheld. A **confirmed authorization denial on the first release** (suspended agent, revoked Permission, retired integration, ...) makes the output **permanently withheld** (`OUTPUT_WITHHELD`). **Indeterminate** applicability withholds only that attempt and leaves the result pending release. An **infrastructure or policy-engine failure** never withholds: the attempt rolls back and a later one can release. After a successful release a later denial withholds **only that attempt** and the status stays `EXECUTED`. A response that is lost after the first release commits means the next retrieval is already a "later" one.
- Drafts get demonstration checks only (length 20 to 2,000 characters and three literal phrases, case-insensitive). They also flag quoted or negated uses and miss differently worded claims. They are **not** a claim of content safety.
- What the provider is sent: fixed instructions plus the typed ticket id, subject, summary and your bounded instructions, as JSON data in a separate message. Never the customer's email, the conversation, HR data, credentials, session references, the requester handle or any governance record.

**Limits.** Output already returned in a response cannot be recalled, and a recorded release does not prove the client received it. The system does not control or cancel provider-side processing and cannot recall what was transmitted. Atomicity covers only this system's own database. The live-provider demonstration (task 20) is not implemented and not authorized.

## Integration registration and credentials (R2.3)
An Administrator registers an integration in **Governance actions > Integrations** (or `POST /api/v1/governance/integrations`, session, CSRF and Origin checks as for every governance write). The record holds name, vendor, version, owner, description, agent and status. A record that omits a field is rejected and each missing field is named (R2.4). There is no delete: **retire** is final (R2.5, R2.6). Integrations are not part of the governance document, so configuration apply and export never see them.

**Registering does not make an integration able to authenticate, and the browser never receives a key.** The credential is issued only by the operator, on the machine that runs the server, with the operator database role:

```
install -d -m 700 "$HOME/.pgg-secrets"                      # once: a private directory OUTSIDE this repository
( umask 077; npm run -s operator -- issue-integration-key --integration <integration-id> > "$HOME/.pgg-secrets/<integration-id>.key" )
```
The subshell's `umask 077` makes the shell create the output file as owner-only (`0600`) from the first byte, so the key is never briefly readable by others. The file lives outside the repository so it cannot be committed. - The key (32 random bytes, `pgg_int_` prefix) is printed once, alone, on stdout, after the credential committed. Messages go to stderr. `-s` keeps npm's own banner out of the file. It is never an argument, a URL, a log line, an audit value, an export or a response. Only its SHA-256 hash is stored. Put it in the agent's secret store (for the demo, `INTEGRATION_KEY` in the git-ignored `.env`), then delete the key file.
- Issuing refuses when a credential already exists. **A lost output is never fixed by automatic re-issue.** Recovery, in order of preference: (1) `npm run -s operator -- revoke-integration-key --integration <id> --reason "<why>"`, then issue again. **This is a destructive credential replacement, not automatic re-issue:** the previous credential stops working immediately and cannot be recovered, and every client holding it must be given the new key. The integration keeps its identity, requests and history. (2) Retire the integration and register a new one. The replacement is a **new integration identity**: nothing transfers automatically, not the old key, requests, approvals or receipts. This is not transparent key rotation.
- Audit events record the operator, the integration ID (the authoritative identity) and a short non-unique label of the stored hash. The label is not an identifier or a credential. Never a key.
- Retirement stops every gateway path at once (new requests, matching retries and receipt return, status lookups, execute). A caller using a retired integration's credential gets only the generic `401 unauthorized`. Under the exclusive governance lock retirement also closes the integration's open local requests (DENIED with the dedicated Reason Code `INTEGRATION_RETIRED`, task and approval INVALIDATED), keeps completed effects, receipts and evidence, and rolls back entirely if its audit event cannot be written. Nothing is restored. Hosted-model requests are excluded from this closure. `INTEGRATION_RETIRED` is stored request metadata and audit evidence for authorized users; revoking a credential alone does not use it and closes nothing. It is an explicitly approved semantic correction to the glossary (not a broadening of `AGENT_NOT_REGISTERED`).
- The demo console binds to the single ACTIVE integration that holds a credential. If more than one qualifies it refuses (`integration_ambiguous`) instead of guessing.
- **Legacy seeded integration.** The integration created by `npm run seed` predates application registration. The seed document declares no version or owner, so both are unrecorded (NULL, shown as "not recorded"); nothing was copied from the agent or invented. It is not a fully compliant new registration. Complete metadata is mandatory for every integration registered through the application (R2.3, R2.4, enforced by the API and a database check). See the requirement gap below.

**Requirement gap, stated plainly.** R2.3 and R2.4 are triggered by registration or a submitted record, so they are met for every application registration. They do not say that an existing record must be complete, so the legacy seeded row is recorded as an exception, not as compliant. Two criteria that concern existing records are NOT satisfied for it: R2.7 (the inventory lists Integrations *with their owners*; the inventory view is not built yet, S5, and this row has no owner to show) and R2.8 (assets enter only through explicit registration by an authenticated user; this row was operator-seeded). Closing the gap needs the real version and owner (a user decision) recorded through an authorised path, or the row retired and registered again. Nothing was changed on `pgg_dev` and the seeded row was not modified.

## Resetting the development database

`npm run db:reset:dev` recreates `pgg_dev` empty; then `npm run db:migrate` and `npm run seed`. It is deliberately hard to point at the wrong thing: it only ever resets `pgg_dev`, refuses unless the configuration resolves to `127.0.0.1:55432`, refuses an inherited `DATABASE_URL` that points anywhere else, checks that the server on that port is the project-local cluster, and refuses while the server or agent is running. All of those checks run before any connection is opened. Stop `npm run dev` first. Tests recreate their own databases (`pgg_test`, `pgg_e2e`) and cannot touch `pgg_dev`.

## Security notes

- Passwords and keys are stored only as hashes (argon2id, SHA-256, HMAC). `.env` is git-ignored; `.env.example` holds placeholders only.
- The browser holds only an HttpOnly session cookie (`__Host-` prefix and `Secure` in production mode) and an in-memory CSRF token. It never sees the integration key or a Requester Session Reference. The e2e test `B-01` checks this.
- In local development the cookie is named `pgg_session` and is not `Secure`, because plain `http://localhost` cannot carry Secure cookies in every browser. This is the only relaxation. Set `PGG_SECURE_COOKIES=true` for the production cookie shape, and `NODE_ENV=production` forces it and requires HTTPS origins. The e2e stack runs with the production cookie shape.
- The audit trail is append-only under application and database controls. It is **not** tamper-proof against a privileged database operator.

## Known gaps and verification limits

- **NOT RUN, Docker Compose (V-01):** `docker-compose.yml` is written and parses as YAML, but Docker was never started. Everything was verified on the project-local cluster. Do not treat Docker-based startup as supported or verified until V-01 is run. Task 2.1 stays open for this reason.
- **NOT RUN, remote GitHub Actions (V-02):** no workflow result has been checked. The user has pushed the commits manually, which does not verify the workflow. `npm run ci:local` runs the same steps locally.
- Details of both: `.kiro/specs/purposegovgate-mvp/tasks.md`, "Verification exceptions at the S1 checkpoint".
- **Audit scope (R16.2):** an attempt to modify or delete an audit row *through the application* is rejected, rolled back and recorded as a new event. Direct SQL outside the application is rejected by PostgreSQL but is not itself recorded as an application Audit Event. See `docs/implementation-notes.md`, "R16.2".
- **S2 limits.**
  - **Agent restart and new refunds.** The agent keeps pending refunds in memory only (it has no database by design), so it cannot tell a first request from one whose memory it lost, and a request may already exist at the gateway without the agent seeing it. Therefore:
    - "Check my refund" and retry-like words ("retry", "again", "resubmit") never create anything. After a restart the agent says it cannot recover the request, and sends, executes and generates nothing.
    - A plain "Refund £12.50 for TCK-1042" that matches nothing the agent remembers is not submitted. The agent asks whether it is a genuinely new refund or an attempt to continue an earlier one. Only an explicit "New refund £12.50 for TCK-1042" (or "another" or "separate") creates a request, with a new key.
    - Recovery of an earlier request through the agent is **not possible** in the MVP. The Requests page is view-only: it shows what was recorded and cannot run or resume a refund. A refund that was approved but not executed when the agent lost its memory is not run by the agent, and its approval lapses by itself when its period ends.
    - Options that would close this (deterministic keys, an open-requests summary on the internal hop, a duplicate flag on the approval queue) change approved interfaces and were not done. See `docs/implementation-notes.md`, "S2 closeout, 3".
  - **Expiry.** A task expires 24 hours after it is created and an approval 60 minutes after APPROVE. Both are startup configuration: `PGG_APPROVAL_TASK_EXPIRY_HOURS` (hours) and `PGG_APPROVAL_VALIDITY_MINUTES` (minutes), positive numbers, with those defaults; invalid values stop startup. Each expiry is stored when the task or approval is created, so changing a value affects only later ones. There is no configuration UI or live update. Until the S3 sweeper exists, an expired task that nobody touches still shows its stored status in the Requests list, although every decision and execute treats it as expired.
  - Governance mutation endpoints (suspension, owner changes, permission revoke), the invalidation fan-out and the sweeper are slice S3. Tests that need those effects use helpers that follow the lock protocol. There is one write operation (the refund fixture); the outbox and hosted drafting are S4.
- **S3 limits.**
  - The governance document covers vendors, models, use cases and owners, agents, datasets, tools, Permissions and policy rules. Accounts, credentials, integrations, fixtures and system state are not part of it.
  - **Omission never retires anything.** Leaving a vendor, model, use case, agent, dataset, tool or Permission out of the document is refused (the plan says "retire it"; for a Permission, "set it to REVOKED"), and so is leaving out an entry that others still refer to (a dangling reference). Retirement is an explicit status edit: RETIRED for vendors, models, datasets, tools, agents and use cases; REVOKED for a Permission. Only a policy rule may be left out, and then its earlier Decisions, Approvals, audit events and earlier configuration versions keep naming it, and the removal event records the rule's full previous content.
  - An agent retired while suspended keeps its suspension record as history. Resume cannot reactivate it, nothing is restored, and the view shows it as retired and final. There is no reactivation workflow.
  - **Known gaps (required, not built):** the R7.8 "internal governance classification" label is shown in the approval queue, the Governance use-case table, proposals, the configuration editor and preview, and the tier section. Views not built yet (agent detail, dashboard, MCP read API, limitations view) still owe it. The tier guidance panel (R7.2, R7.3) is implemented. A removed policy rule's ID is permanently reserved (audit history, decisions and approvals), and a document that reuses it is rejected whole. **R2.3 is implemented for registration through the application. The operator-seeded integration is a legacy record without version or owner, and R2.7 (inventory shows owners) and R2.8 (assets only through explicit registration) are not met for it (tracked as exception EX-1 in `docs/implementation-notes.md`). See the requirement gap in "Integration registration and credentials".**
  - A risk-tier downgrade must be submitted alone, and one at a time. A mixed submission is rejected whole.
  - The policy engine does not consult the risk tier, so a tier change has no effect on decisions yet. It is recorded and audited, nothing more.
  - A rule whose scope is later narrowed so it no longer matches a request that it governed is treated as an Applicable Policy Change (the previous version applied, R30.3). This errs toward asking for a fresh approval. See design 4.5.1.
  - Blocked requests are visible to the Security Owner, Reviewers and Administrators in the Governance view. There is no push notification.
  - The sweeper handles one batch of 50 per run; DISPATCHED and RESULT_RECORDED requests are not expired by it (slice S4).
  - The lint rule against a shared-to-exclusive lock upgrade is syntactic. The runtime nesting guard, the exclusive-lock trigger and the race tests are the other layers; none of them alone proves every lock-order property.
- Monitoring, MCP and reset arrive in S5 and S6.
