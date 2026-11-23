<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/purposegovgate-lockup-on-dark.svg">
    <img src="docs/brand/purposegovgate-lockup-on-light.svg" alt="PurposeGovGate: Agent action → governance gate" width="480">
  </picture>
</p>

# PurposeGovGate

**Agent Action → Governance Gate.** Let agents work. Make humans accountable for what matters.

An AI agent never touches data directly. Every action goes through a gateway that checks it against registered purposes, permissions and policy, records the decision in an append-only audit trail, and only then lets it run.

> **Status: slices S1 to S6 are accepted with the documented limits (checkpoint 31). The final-candidate local regression gate passed once, cleanly, on commit `18e2a35` (`npm run ci:local`: checks, lint, typecheck, unit, 68 DB test files, build, 34 browser tests); the performance run and a clean-clone run are not done. Separately, remote CI passed on commit `6de50a1`: the `ci` workflow, run 44544021731, completed successfully with both `test` and `e2e` successful (V-02, closed; see "Known gaps and verification limits"). Docker verification also passed on commit `48d5022` (V-01, closed: PostgreSQL from Compose plus the deployment image, run once with a documented isolation override; task 2.1 stays open because its role tests were not run).** Exception **EX-1** (the seeded integration without a recorded version or owner) is resolved in the seed by an approved demonstration-fixture policy (see "Integration registration and credentials"); the local development database `pgg_dev` was not touched and still holds the old row until it is separately reset and re-seeded. **NOT RUN:** the performance run (manual, so `docs/EVALUATION.md` has no measured numbers), a person's accessibility pass, and the optional live-model task 20. See "Known gaps and verification limits".

All data is synthetic. By default and in every automated test, the "hosted model" is a deterministic fake that makes no network call. Nothing here calls a real AI provider, a cloud service or a paid resource unless a person deliberately configures one (not authorized for this build). License: not yet chosen (see "License").

## What it does

**S1**
- Browse the public pages without an account (landing page, About us, Contact, Limitations), then sign in as a demo account and talk to a scripted, local agent (`SupportRefundAgent v1.0`).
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

## Demo script

`docs/DEMO.md` is the full script, with the account for each step: the refund approval flow (an allowed read, a denied read, a request that waits for a different person, a single atomic effect and a receipt), a governance change in mid-flight, the drafted reply and the outbox, the first-versus-later release behavior, monitoring and the read-only tool, and the maintenance banner. About 15 minutes. Everything is synthetic (`docs/DEMO_DATA.md`).

## Limitations

The application's Limitations page shows the same statements. They are repeated here word for word, and `npm run docs:check` fails if this list and the page differ.

- Risk Tiers are internal governance classifications under configured Policy. They are not legal, regulatory or compliance determinations.
- The inventory is a Recorded Inventory of explicitly registered Assets. It is not automatic discovery.
- Monitoring consists only of the Monitoring Checks in Requirement 18. It does not detect all hallucinations, drift, misuse or anomalies.
- Audit storage is append-only under normal application controls. It is not tamper-proof.
- Retention settings are informational and are not enforced.
- The Gateway governs only the Supported Integration. Actions submitted outside it are not governed.
- Transactional atomicity covers only the System's own database.
- The System promises at most one application-initiated dispatch per Hosted Model Operation. It does not promise exactly-once provider execution, and it cannot recall inputs that were transmitted.
- Rejected attempts made while storage is unavailable can go unrecorded.
- Separation of duties is enforced per authenticated account.
- Output, receipts or data already delivered in a response cannot be recalled, and a recorded release does not prove that the client received it.

- An ALLOW outcome means allowed under configured policy. No outcome is described as legally compliant or certified. The System does not claim to prevent all harmful actions and is not production-ready for audit retention or records-management compliance.
- Every cost figure is a synthetic estimate in simulation units. It is not vendor billing or actual spend.

## Intentional behaviors

These are deliberate, documented and tested. They are not defects.

1. **Intentional behavior 1.** A status lookup by request ID or idempotency key returns permitted status metadata only. A matching retry of a committed local write may return the authorized, redacted Operation Receipt, with no second effect.
2. **Intentional behavior 2.** A confirmed hard authorization denial on the first release of a model result sets the request to OUTPUT_WITHHELD, which is terminal, so that result is withheld permanently. A denial on a later retrieval of an EXECUTED result withholds only that attempt and the status stays EXECUTED. If applicability cannot be determined, only the current attempt is withheld and the result stays pending release.
3. **Intentional behavior 3.** An infrastructure failure (a lock timeout, a connection loss, an audit-write failure or a policy-engine exception) is not an authorization denial. It is reported as a response-only result and never sets OUTPUT_WITHHELD.

The first-versus-later release behavior (number 2) is walked through in `docs/DEMO.md`.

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

Open **http://localhost:4000** (use `localhost`, not `127.0.0.1`: the Origin check allows exactly the origins listed in `PUBLIC_ORIGINS`). Without signing in you can browse the public landing page, About us, Contact and Limitations; they show static text only and request no data. **Try the demo**, **Open demo** or **Demo console** opens a sign-in dialog over the current page: sign in there as `demo-requester` and the Demo console (`#/demo`) opens. The **Sign in** link opens the standalone sign-in page (`#/signin`), which also leads to the Demo console. Any other address that needs a session (for example `#/requests`) shows the sign-in form at that address and then that page. The password is the value of `SEED_PASSWORD_DEMO_REQUESTER` in your `.env`; it is never shown in the browser. Stop everything with Ctrl+C, and stop the database with `node scripts/db-local.mjs stop`.

**Docker instead of the local cluster:** `docker compose up -d db` replaces the `db-local.mjs init` and `start` steps. Run one or the other, not both, because both use port 55432. The database service was verified once, on commit `48d5022` (V-01), but only through a temporary override kept outside the repository: `docker-compose.yml` hardcodes the database name `pgg_dev`, and the verification used a different throwaway name. The command as written here was not run, and the compose file was not changed. See `docs/implementation-notes.md`, "V-01: Docker verification".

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
| `AGENT_HOSTPORT`, `GATEWAY_HOSTPORT` | server, agent (deployment only) | the internal hops as `host:port` on a private network. When one is present, the matching `AGENT_URL` or `GATEWAY_URL` must be absent (even an empty one is refused). Leave unset locally |
| `PGG_DB_SSLMODE` | all database connections (deployment only) | opt-in TLS: `disable`, `no-verify` (encrypted, server **not** authenticated) or `verify-full`. Leave unset locally; see `docs/DEPLOY.md` |
| `DATABASE_URL` | server (optional) | overrides the application connection only. An empty or whitespace value stops startup |
| `PGG_MODEL_TIMEOUT_MS` | server | the one provider call's timeout (default 30000 ms) |
| `PGG_API_URL`, `PGG_MCP_TOKEN` | the **MCP client's** environment for `apps/mcp` only (not the server) | the server's origin, and a read token the operator issued. Never put the token in `.env`, a repository file or a shared place: see the S5 section |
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
npm run docs:check        # submission documents: required files, novelty statement and limitations verbatim, no unqualified overclaim, current notices, only measured numbers
npm run notices           # regenerates docs/THIRD_PARTY_NOTICES.md from package-lock.json
npm run perf -- --dry-run # validates the performance harness configuration; creates and starts nothing (the real run is manual)
```

Databases are kept apart: `pgg_dev` is yours, `pgg_test` is recreated by `test:db`, and `pgg_e2e` is recreated by `test:e2e`. Test helpers refuse to reset any other database name. `npm run ci:local` runs the whole CI sequence.

## Layout

| Path | Purpose |
| --- | --- |
| `packages/core` | Policy engine, schemas, reason codes, digest, redaction (pure, no I/O) |
| `apps/server` | Gateway (`/gw/v1`), human API (`/api/v1`), audit, intake, migrations CLI |
| `apps/agent` | Deterministic demo agent. No database access |
| `apps/web` | React single-page app (public pages, sign-in page and dialog, demo console, requests, audit timeline) |
| `apps/mcp` | Read-only MCP server (stdio, six tools, HTTP client of the read API) |
| `db/migrations` | SQL migrations (up and down) |
| `config/governance.seed.json` | Synthetic governance configuration and fixtures |
| `e2e` | Playwright tests |
| `scripts` | local database, secrets and CI helpers; the performance harness (`perf`), the notices generator and `docs:check` |
| `Dockerfile`, `.dockerignore` | the container image (its earlier form built and run once, V-01; the current command-only form not built; `docs/DEPLOY.md`) |
| `render.yaml` | the Render Blueprint, prepared and not applied (`docs/RENDER-IMPLEMENTATION-PLAN.md`) |
| `docs` | demo script, reset runbook, deployment, evaluation, originality, demo-data statement, third-party notices |

## Hosted drafting, unknown outcomes and release (S4)
The agent asks for a draft reply to a ticket. The agent never calls a model: the governance **server** makes the call, as a governed Hosted Model Operation.

**Try it** (after `npm run seed`, with the agent and server running): sign in as `demo-requester` (the Demo console opens), then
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

## Monitoring, read-only MCP, views and accessibility (S5)
**Monitoring ("Watchtower").** A monitor loop inside the server (every 5 seconds) evaluates **recorded facts** against eight checks (R18): repeated denials, a tool that was not approved, data outside the approved scope, data volume, tool usage, synthetic cost, and the draft phrase and length check with its failure rate. It writes Alerts and nothing else: it changes no Permission, Policy, Agent, Use Case, Suspension or Approval. It runs as the narrow database role `pgg_view`, which the database itself refuses any access to the stored model output, so no Alert, evidence row, view or tool response can contain a draft's text.
- Open **Monitoring** (Administrators, Reviewers, Auditors and Accountable Owners). Each check shows its ID, inputs, threshold, window and this limitation: it detects only the configured pattern and does not assess factual accuracy. Every threshold marked "demonstration default" is a default, not a recommendation. A check that could not be evaluated, or a monitor that has not scanned recently, is shown as **Not evaluated** with the reason. It is never shown as passed or as zero.
- An Alert shows its severity as text, the observed value, the threshold and **configuration version applied**, the default owner (Security Owner for access, data and repeated denials; Business Owner for volume, usage, cost and draft quality), taken from the affected use case when the Alert was created ("unassigned" when the use case has none; nothing is invented), its evidence, and a recommendation. **A recommendation never acts.** Where it recommends suspension, the owner sees a control that calls the existing governance paths: an Administrator or the Security Owner can suspend the agent, a Business, Data or Legal Owner can submit a Suspension Request, and a Reviewer or an Auditor sees the Alert and can do neither.
- A Reviewer or an Administrator sets an Alert to Acknowledged, Investigating, Resolved or False positive. Each change is a new audit event, and the original evidence is never changed. A resolved Alert is final: if the condition matches again the monitor opens a new Alert. While an Alert is open, a new match attaches evidence to the same Alert instead of creating a duplicate.
- An Administrator edits thresholds, windows, the **synthetic cost** per model invocation and per tool invocation (defaults 1.00 simulation unit each; simulation units, not money), the draft length bounds and the prohibited-phrase list. Each edit is a new numbered version with an audit event. It changes no Decision, Approval or Permission, earlier Alerts keep the version they recorded, and a price change does not reprice history: each invocation's price is stored when it began.
- **What is counted.** A hosted model call counts as one model invocation when its dispatch is reserved (even if the outcome later became unknown). A local tool call counts as one tool invocation when its start is recorded: an authorized local attempt writes a durable start (`usage_starts`, migration 0009) in its own short transaction (T_start) BEFORE the commit point, with its price, and the attempt does not run if that cannot be recorded. Each execution attempt is its own start, so a retry after a transient failure counts again; a replay, a status read, an approval wait, a terminal attempt row or a repeated monitor scan creates no start. A dataset read is not a tool call. A hosted call is not also a tool call. **Counting rules:** an attempt whose start committed is counted once even if its request was settled before the commit point (for example by a suspension); it then has no terminal row. An unconfirmed start COMMIT that later proves to exist is counted once (at most one start per uncertain commit; no test exercises that path). Attempt rows written before 0009 are legacy data, counted once through a fallback and priced by timestamp, which is not the current pricing rule. A hosted request that fails revalidation at execute never reached a reservation or provider call, so its LOCAL rolled-back row is not counted and carries no synthetic cost. An unreadable monitoring configuration stops a local start and a hosted reservation (fail closed, before any provider call).
- The phrase check is a **heuristic review signal for premature refund-completion language**. It matches literal text case-insensitively, so it also flags a quoted or negated use of a phrase and misses a differently worded claim. It does not detect hallucinations or prove that a draft is correct.

**Dashboard, inventory and Limitations.** *Dashboard* shows the Recorded Inventory (agents, use cases, datasets, tools, models, vendors, integrations; owners, status, version; "unlinked" marked), pending approvals, recent decisions in plain language beside their code, **Recorded policy denials** (denials recorded under configured policy; not a determination of a legal or regulatory violation), active Alerts (listed separately), and an audit search. *Agent detail* ("Coven registry") shows the purpose, risk tier, owners, scope ("Circle of reach"), high-impact actions, recent actions and Alerts. *Limitations* lists every R25.4 statement and the intentional behaviors.
- **Who sees what.** One definition is used for every list, count, search, total and single-object read, in the browser and in the MCP tools: Administrators, Reviewers and Auditors see everything (findings only where R11.13 allows), an Accountable Owner sees only the use cases they are **assigned** to and what is linked to them (holding the role name alone grants nothing), and a plain Requester sees only their own requests. Anything else answers exactly as an object that does not exist.
- **Risk tiers** are labelled everywhere as an internal governance classification under configured Policy.
- **Seeded demonstration integration (EX-1, resolved in the seed).** The seed registers "Support & Refund Demo Integration" with its vendor (PurposeGovGate Demo), version (1.0.0-demo) and owner (the Demo Business Owner account), so the inventory and the agent page show them and the Limitations notice is not derived. The "not recorded" labels and the notice remain for any environment that still holds an incomplete integration, such as an older `pgg_dev`. The row still says it was created by the operator seed with no application registration record.

**Read-only MCP.** `apps/mcp` is a stdio server with exactly six tools: `list_agents`, `get_agent_scope`, `get_pending_approvals`, `get_request_audit_timeline`, `list_alerts_and_violations` and `explain_decision`. It is an HTTP client of `GET /api/v1/read/*`: it has no database driver or URL and no write route, and `npm run check:mcp-deps` fails if one appears. The server authorizes every call against the token's scopes (`read:agents`, `read:scope`, `read:approvals`, `read:audit`, `read:alerts`, `read:explain`), the account's **current** roles and object-level visibility; it checks expiry, revocation and that the account is active on every call. That is enforcement at the server. It is not physical revocation: whoever holds the string still holds it, and it stops working.
```bash
# 1. The operator issues a token for one human account (default 7 days, at most 30). The token is printed ONCE, alone, on stdout. -s keeps npm's banner out of the file.
install -d -m 700 "$HOME/.pgg-secrets"
( umask 077; npm run -s operator -- mcp-token issue --account <account-id> --scopes read:agents,read:scope,read:alerts --ttl 7 > "$HOME/.pgg-secrets/mcp.token" )
npm run -s operator -- mcp-token list                 # IDs, display prefixes, accounts, scopes, expiry. Never the token or its hash
npm run -s operator -- mcp-token revoke <token-id> --reason "<why>"
# 2. The MCP client starts the server with the token in ITS environment (never in a repository file):
PGG_API_URL=http://127.0.0.1:4000 PGG_MCP_TOKEN="$(cat "$HOME/.pgg-secrets/mcp.token")" npx tsx apps/mcp/src/index.ts
```
The server never prints the token. It talks to **one** origin (`PGG_API_URL`; `https`, or `http` only for a loopback host), sends the token only there, and refuses a redirect instead of forwarding the credential. A lost token is revoked and issued again; nothing shows it a second time.

**Accessibility and theme.** Dark by default, system fonts, no animation (and none at all when the browser asks for reduced motion), no sound and no game mechanics. Themed labels are heading text only and always carry the plain term: Watchtower (Monitoring), Coven registry (Agent detail), Circle of reach (Scope), Threshold (Approval queue), Black ledger (Audit timeline and search). Controls have a 3:1 boundary, focus is visible on every kind of control, there is a skip link, and focus moves to the page heading when the page changes. `e2e/U-01.a11y.spec.ts` runs axe-core on every view and drives the refund journey, the outbox journey, viewing an agent, deciding an approval, viewing the audit trail and exporting the evidence bundle with the keyboard only. **A clean axe run does not show that the interface is accessible.** The manual keyboard and screen-reader walkthrough and the manual theme-restraint review are **NOT RUN** until a person performs them (checkpoint 26).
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
- **Seeded demonstration integration.** The integration created by `npm run seed` is labelled demonstration data: name "Support & Refund Demo Integration", vendor "PurposeGovGate Demo" (a seeded demonstration vendor, not a real organization), version `1.0.0-demo`, owner `demo-business-owner`, status ACTIVE, description "Seeded demonstration integration for the support and refund agent in the PurposeGovGate demo environment." These are demonstration values, not production facts. Its key is the environment key the seed hashes (`INTEGRATION_KEY`), the established bootstrap path. The seed schema now requires vendor, version and owner for every seeded integration, so a seed cannot create one without them. Complete metadata is also mandatory for every integration registered through the application (R2.3, R2.4, enforced by the API and a database check).

**EX-1, stated plainly.** Before this change the seeded row had no version or owner, so R2.7 (the inventory lists Integrations with their owners) and R2.8 (assets enter only through explicit registration by an authenticated user) were not met for it. **Now:** the seed records its version, vendor and owner, so R2.3's data and R2.7 are met. **R2.8 is met only under the approved demonstration-fixture policy** (the owner's decision, option b): the seed is the bootstrap path for every synthetic demonstration asset, and no authenticated person registered this row. For that reason `registered_by` stays empty, so the row never claims a person registered it, and the views still say it was created by the operator seed. The resolution is the content of the seed, verified by tests; a reset on its own resolves nothing. `pgg_dev` was not changed, and its existing row stays as it was until the owner approves resetting and seeding it.

## Resetting the development database

`npm run db:reset:dev` recreates `pgg_dev` empty; then `npm run db:migrate` and `npm run seed`. It is deliberately hard to point at the wrong thing: it only ever resets `pgg_dev`, refuses unless the configuration resolves to `127.0.0.1:55432`, refuses an inherited `DATABASE_URL` that points anywhere else, checks that the server on that port is the project-local cluster, and refuses while the server or agent is running. All of those checks run before any connection is opened. Stop `npm run dev` first. Tests recreate their own databases (`pgg_test`, `pgg_e2e`) and cannot touch `pgg_dev`.

## Reset and maintenance (S6)

An operator, from a shell on the host, can put the environment in **maintenance** (every page shows a banner; new requests, approval decisions, governance changes, executions, releases, exports and the monitor are refused with `ENVIRONMENT_RESET_IN_PROGRESS`; reads, login and the system's own recording of a hosted result continue), wait for **Quiescence** (no live server heartbeat, no active dispatch lease), take a redacted **export** or explicitly skip it, and **tear down** the schema of an allow-listed disposable database to start a **new generation** whose first audit event records the reset. There is no route for any of it.

**Pre-reset audit history does not survive teardown, and no continuous or tamper-proof audit chain across a reset is claimed.** The reset also cannot recall inputs already sent to a model provider or stop provider-side processing. The full runbook, the downtime, the phases, recovery after an abort and safe handling of the export: `docs/RESET.md`.

```sh
npm run -s operator -- reset start        # then stop the server and agent
npm run -s operator -- reset drain
npm run -s operator -- reset export --out <a new file outside this repository>
npm run -s operator -- reset teardown --config config/governance.seed.json --confirm-database <exact name>
```

## Deployment

`Dockerfile` and `.dockerignore` describe one image that runs the server by default and the agent on request, as a non-root user, with no secret baked in. **The image was built and run once on a local machine** (V-01, commit `48d5022`: health check, non-root user 10001, read-only root file system, no secret or test file inside, and the refusal of an `http://` origin in production), and nothing has been provisioned. Its text is also checked statically by a unit test. `NODE_ENV=production` refuses to start without HTTPS origins and secure cookies. See `docs/DEPLOY.md`. Since V-01 the `Dockerfile` has changed to a command-only form (no `ENTRYPOINT`; the agent starts with `tsx apps/agent/src/index.ts`), which **has not been built or run**. A Render Blueprint (`render.yaml`) and its plan (`docs/RENDER-IMPLEMENTATION-PLAN.md`) are prepared and **not applied**: nothing exists on Render, and public exposure stays blocked until the login-lockout issue is resolved or its risk is explicitly accepted. The repository's Blueprint test reads the file with its own subset parser; it is not Render-side validation.

## Performance

`npm run perf` is the harness for the documented workload (five synthetic agents, ten requests a second, sixty seconds, the fake provider) with server-side timings and optional Playwright page loads. Its dry run is automated; **the real run is manual and has not been run**, so `docs/EVALUATION.md` contains targets (labelled as targets) and **no measured numbers**.

## How Kiro was used

The project was specified and built in Kiro's spec-driven workflow, with an AI agent doing the work inside the IDE and a person deciding.

- **Spec first.** `.kiro/specs/purposegovgate-mvp/` holds the requirements (34, each with acceptance criteria), the design, and the task list with its slices (S1 to S6) and checkpoint tasks. Code, tests and documents trace back to numbered requirements and tasks.
- **Slice by slice, with a human at each checkpoint.** Every slice ended at a checkpoint where the owner reviewed what was done and what was not, and approved or sent it back. Changes to the plan were recorded as dated amendments ("S4 amendments", "S6 amendments") before any code changed.
- **Preflights.** Before each slice the agent read the specification and the code, reported scope, risks and conflicts, and waited for decisions. The owner's answers are recorded in the specification.
- **Tests that could fail.** Several fixes were written test first and confirmed red before the change (for example the mapping-storage failure test, A-03, and the maintenance admission tests). Selected safety properties were checked by breaking the code on purpose and watching a test fail.
- **Evidence kept honest.** `docs/implementation-notes.md` records what was run, what was not, and what is carried forward. Items that were not run (the performance run, a person's accessibility pass) are named as such in every place they matter.
- **What the agent did not do.** It did not push, publish, provision anything, create a license, or call a real provider; those are the owner's actions or are still undecided.
- **Not used.** Steering files and hooks were drafted as proposals (`docs/implementation-notes.md`, sections 5 and 6) but were not created in this repository. The MCP server in `apps/mcp` is part of the product (a read-only governance tool); it is not how Kiro was driven.

## Originality and third-party software

> PurposeGovGate combines a registered agent inventory, purpose-bound least-privilege permissions, pre-execution policy enforcement, human approval for high-impact actions, append-only audit evidence, and operational monitoring in one focused agent-governance workflow. It does not claim to invent agent identity, authorization, audit logging, or AI governance.

`docs/ORIGINALITY.md` states the specific contribution, the products and capabilities it overlaps with, what was left out on purpose, and the open-source software used. `docs/THIRD_PARTY_NOTICES.md` lists every package with its license, in separate runtime and development sections, generated from `package-lock.json`. For each package it gives the version, license, copyright holder, license text (or a pointer to the upstream text) and source; what could not be collected is marked as such.

## License

**License: not yet chosen.** There is no `LICENSE` file, because the choice belongs to the project owner (decision D-LIC). Until one exists the repository grants no permission to reuse the code. `npm run docs:check -- --final`, the submission check, fails while it is missing.

## Security notes

- Passwords and keys are stored only as hashes (argon2id, SHA-256, HMAC). `.env` is git-ignored; `.env.example` holds placeholders only.
- The browser holds only an HttpOnly session cookie (`__Host-` prefix and `Secure` in production mode) and an in-memory CSRF token. It never sees the integration key or a Requester Session Reference. The e2e test `B-01` checks this.
- In local development the cookie is named `pgg_session` and is not `Secure`, because plain `http://localhost` cannot carry Secure cookies in every browser. This is the only relaxation. Set `PGG_SECURE_COOKIES=true` for the production cookie shape, and `NODE_ENV=production` forces it and requires HTTPS origins. The e2e stack runs with the production cookie shape.
- The audit trail is append-only under application and database controls. It is **not** tamper-proof against a privileged database operator.

## Known gaps and verification limits

- **VERIFIED, Docker (V-01), with a documented deviation:** on commit `48d50229a511e255a76cba7376388d86d50dee58`, check A ran the README application steps (`db:create`, `db:migrate`, `seed`, `dev`) on the host with Compose providing PostgreSQL 16, and check B ran the deployment image against a fresh, separate disposable volume. Both applied migrations 0001 to 0010 and seeded eight accounts. Both used a throwaway database named `pgg_docker_check`, not `pgg_dev`, through a temporary Compose override kept outside the repository, because `docker-compose.yml` hardcodes `pgg_dev`. **The command `docker compose up -d db` as written was not run.** Details, the exact invocation, and the follow-ups: `docs/implementation-notes.md`, "V-01: Docker verification". **Not covered:** task 2.1 stays open because `db.roles` and the permission probes were not run; the optional probes were skipped; nothing was provisioned; the image was not scanned.
- **VERIFIED, remote GitHub Actions (V-02):** the workflow `ci` ran on GitHub Actions for the push to `main` at commit `6de50a1498cef9a0187f033740f69821a9632b51` ([run 44544021731](https://github.com/Murugarajr/purposegovgate/actions/runs/44544021731)): completed, conclusion success, with both required jobs, `test` and `e2e`, successful. History: the earlier run 43838227476 on `8ba695e` failed in `e2e`, and the e2e helpers and the audit-search keyboard test were then corrected in `6de50a1`. The passing run verifies that revision. It does not establish why the earlier keyboard focus step failed. Before these runs V-02 was NOT RUN (no result had been checked). This remote result is separate from the local regression gate on `18e2a35`. `npm run ci:local` runs the same steps locally.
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
  - **Known gaps (required, not built):** the R7.8 "internal governance classification" label is shown in the approval queue, the Governance use-case table, proposals, the configuration editor and preview, the tier section and (S5) the dashboard, the agent and use case views and the read API. The tier guidance panel (R7.2, R7.3) is implemented. A removed policy rule's ID is permanently reserved (audit history, decisions and approvals), and a document that reuses it is rejected whole. **R2.3 is implemented for registration through the application, and the seeded demonstration integration records its version, vendor and owner (exception EX-1, resolved under the approved fixture policy: see "Integration registration and credentials").**
  - A risk-tier downgrade must be submitted alone, and one at a time. A mixed submission is rejected whole.
  - The policy engine does not consult the risk tier, so a tier change has no effect on decisions yet. It is recorded and audited, nothing more.
  - A rule whose scope is later narrowed so it no longer matches a request that it governed is treated as an Applicable Policy Change (the previous version applied, R30.3). This errs toward asking for a fresh approval. See design 4.5.1.
  - Blocked requests are visible to the Security Owner, Reviewers and Administrators in the Governance view. There is no push notification.
  - The sweeper handles one batch of 50 per run; DISPATCHED and RESULT_RECORDED requests are not expired by it (slice S4).
  - The lint rule against a shared-to-exclusive lock upgrade is syntactic. The runtime nesting guard, the exclusive-lock trigger and the race tests are the other layers; none of them alone proves every lock-order property.
- **S5 limits.**
  - Monitoring evaluates what the system recorded. It does not detect all misuse, hallucinations or drift. The prohibited-phrase check is a heuristic signal with false positives and false negatives. Costs are synthetic estimates in simulation units, never billing.
  - A price edit applies to invocations that begin after it: the price and the configuration version are read in the same transaction that records the start, under the shared governance lock, and an edit takes the exclusive lock. (Before the S5 repair the price was inferred from timestamps, which could use the older version for an attempt that began just before an edit committed; the earlier "few seconds" description of that window was not derived and is withdrawn.)
  - Attempt rows written before migration 0009 are legacy data: counted once through a fallback and priced by the timestamp lookup (not the current rule). A hosted request that failed revalidation at execute is not counted (no reservation, no provider call).
  - If the monitor stops for more than 24 hours, the missed period is recorded as a gap and shown as not evaluated. Within 24 hours the next scan resumes from the last completed scan.
  - Visibility is read fresh on every call. Token checking is enforcement at the server, not physical revocation of a string someone already holds.
  - The existing requests list, request timeline and outbox now follow the same visibility definition as the new views: an Accountable Owner sees only the use cases they are assigned to (S2 let any owner role see every request).
  - **Manual checks:** an agent-driven keyboard-only Chromium session was run (not a person's review). Passed: the four keyboard workflows, reachability and visible focus on every control, focus to the heading after navigation, dark default, paired theme headings, no game or gore content, text labels on severities. **"Skip to main content" was not the first Tab stop after a fresh page load** (the page moved focus to its heading by itself); this was fixed and rechecked: it is now the first Tab stop on all 15 pages that have the link, and the sign-in page (one form, no navigation) has no skip link by design. NOT RUN: screen reader, zoom and reflow, reduced-motion toggle, a second browser, a person's own pass, `summary` controls (none exist). Details: `docs/implementation-notes.md`, "Checkpoint 26 manual checklist session". That session did not change EX-1, V-01 or V-02 (the exception); V-02 and V-01 were verified later (see the V-02 and V-01 entries above).
- **S6 limits.**
  - **The reset command line marks no request `OUTCOME_UNKNOWN` itself** (the design had it do so). The operator role is read-only on requests, attempts and leases, so a lease left active by a stopped server is cleared by starting the server in maintenance and letting its dispatch sweeper record the outcome, then stopping it again. The reset export labels every `DISPATCHED` request as an unrecorded outcome.
  - **The reset export is a redacted summary (`reset-export/1`), not a set of evidence bundles**, because the operator role cannot read stored model output. It holds no Material Parameters, digests or output.
  - **Only the server is heartbeat-tracked.** The agent holds no database access and writes no heartbeat; the operator stops it as a documented step.
  - **The expiry sweeper stays stopped during maintenance. This is a deliberate safety choice, not a conflict with a requirement:** R29.22 lists what may continue and does not require the sweeper, and expiry changes governed state, so it waits until maintenance ends. An approval can therefore stay recorded as pending past its expiry time until then; every decision and execute still treats it as expired.
  - `reset teardown` works only on an allow-listed disposable database. `pgg_dev` can never be torn down this way; use `npm run db:reset:dev`. Teardown re-seeds the same seed file, so the new environment has the seeded demonstration integration with its recorded version, vendor and owner; the reset itself is not what resolved EX-1, the seed content is.
  - **After teardown an old requester reference is unknown** (the table that stored it is gone): a lookup with it is refused as an invalid requester session and an intake with it is recorded as incomplete. **A generation mismatch (`ENVIRONMENT_GENERATION_MISMATCH`) applies to a generation supplied in a request body.**
  - **Known cosmetic limitations.** The seed file's own `label` still reads "slice S2 subset"; it is stored configuration data and editing it would change the configuration digest, so it was left. There is no `.kiroignore` file; no requirement asks for one, and the export patterns are in `.gitignore` and `.dockerignore`.
  - **Not verified:** the container image beyond the single V-01 run (no image scan, no hosting, no HTTPS proxy), a reset of any database but the disposable `pgg_reset_check`, and the performance targets (the remote workflow was verified: see V-02 above). No alert is delivered anywhere: Alerts appear in the application only. The dashboard is not the landing page: a signed-out visitor lands on the public landing page, and signing in opens the Demo console (`#/demo`; signed in, `#/` still opens it).
  - **Outstanding:** the choice of the project's own license (no `LICENSE` file), and, in the third-party notices, the NOTICE files of the Apache-2.0 development tools that ship one (pointed to, not reproduced) and the copyright and text of 56 optional platform builds that were not installed where the data was collected (pointed to upstream).
