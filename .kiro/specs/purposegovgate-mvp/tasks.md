# Implementation Plan

## Overview

### How to read this plan

- **Authority:** `requirements.md` and `design.md` (approved baseline, commit `7e30a33`). Requirement references use `_Requirements: N.M_`; design references use `_Design: §x.y_`.
- **Stack:** TypeScript on Node 22, Fastify, React with Vite, PostgreSQL 16 and Kysely, plus Vitest, fast-check and Playwright with axe-core. No Python and no `.venv`.
- **Structure:** six vertical slices from design §11. Every slice ends at a working end-to-end flow and a **human-review checkpoint**.
- **Test status:** S1 tests were implemented and run; their results are recorded at the S1 checkpoint (task 9). Tests for S2 and later slices are *planned* until a checkpoint records them as run. A test is never marked passing without an actual run.
- **Test IDs:** design tests use their design §10.2 IDs. Tests added during planning are marked *(planning addition)*. The full mapping is in the Test Coverage Map at the end.
- **Tests that need PostgreSQL** run against a project-local PostgreSQL cluster on `127.0.0.1:55432` (`node scripts/db-local.mjs init` and `start`, see the README), using separate guarded databases: `pgg_dev` (development), `pgg_test` (`npm run test:db`) and `pgg_e2e` (`npm run test:e2e`). The Docker Compose path (`docker compose up -d db`) is written but **NOT RUN** (V-01), and CI uses a PostgreSQL service container that has **NOT RUN** remotely (V-02). Deterministic tests always use the fake model provider. Live-model runs are optional manual demonstrations (task 4.8).
- **Open decisions:** only the license choice (D-LIC) remains open. It doesn't block S1 to S5. Planning blocker B1 was resolved (option a, DES-B1) and is folded into the requirements, design and tasks 18.2 and 18.3.

### Intentional behaviors carried into implementation

1. **Status lookups versus retries.** Status lookups by request ID or idempotency key return permitted status metadata only. A matching retry of a committed local write may return the authorized, redacted Operation Receipt, with no second effect. _Requirements: 14.5, 34.7, 34.14 to 34.16, 34.22_
2. **First release versus later release.** A *confirmed Hard Authorization Denial* on the first release of a model result sets the request to OUTPUT_WITHHELD, which is terminal, so that result is withheld permanently. A denial on a *later* retrieval of an EXECUTED result withholds only that attempt; the status stays EXECUTED. *Indeterminate* applicability withholds only the current attempt on either path, returns POLICY_APPLICABILITY_UNKNOWN, keeps the result pending release (RESULT_RECORDED), and routes the finding for review. _Requirements: 32.10, 32.13, 33.4_
3. **Infrastructure failure is not authorization denial.** Lock timeouts, deadlocks, serialization failures, statement timeouts, connection loss, audit-write failure, and policy-engine exceptions roll back the release transaction. They return a Response-Only Result and leave the status unchanged (RESULT_RECORDED or EXECUTED). They never set OUTPUT_WITHHELD. _Requirements: 16.5, 16.12, 32.16, 32.19; Design: §3.2.6, §3.7_

---

## Task Dependency Graph

Slices run in order; each checkpoint gates the next slice. Within a slice, tasks follow the arrows.

```mermaid
flowchart TD
  subgraph S1[S1: smallest vertical slice]
    T1_1[1.1 workspace] --> T1_2[1.2 lint rules] & T1_3[1.3 secret hygiene]
    T1_1 --> T2_1[2.1 roles] --> T2_2[2.2 schema]
    T1_1 --> T3_1[3.1 core schemas] --> T3_2[3.2 digest] & T3_3[3.3 redaction] & T3_4[3.4 policy engine] & T4_1[4.1 seed]
    T1_2 & T1_3 --> T1_4[1.4 CI]
    T2_2 & T4_1 --> T4_2[4.2 seed CLI] --> T5_1[5.1 login/CSRF] --> T5_2[5.2 integration + requester ref]
    T2_2 --> T6_1[6.1 tx helpers]
    T3_2 & T3_4 & T5_2 & T6_1 --> T6_2[6.2 intake] --> T6_3[6.3 lookups]
    T6_2 --> T7_1[7.1 agent] --> T7_2[7.2 web S1] --> T7_3[7.3 B-01]
    T3_3 & T6_2 --> T7_4[7.4 HTTP redaction]
    T4_2 & T7_2 --> T8[8 README/startup] --> C1{{9 Checkpoint S1}}
  end
  subgraph S2[S2: approval, commit point, receipts]
    C1 --> T10_1[10.1 approvals] --> T10_2[10.2 queue UI]
    T10_1 --> T11_1[11.1 commit point] --> T11_2[11.2 reconciliation] --> T12_1[12.1 agent refund]
    T11_1 --> T11_3[11.3 receipts] & T12_2[12.2 export]
    T10_2 & T11_3 & T12_1 & T12_2 --> C2{{13 Checkpoint S2}}
  end
  subgraph S3[S3: governance races]
    C2 --> T14_1[14.1 suspension] --> T14_2[14.2 owners] & T14_3[14.3 config apply]
    T14_3 --> T14_4[14.4 blocked + sweeper] & T14_5[14.5 risk downgrade]
    T14_2 & T14_4 & T14_5 --> T14_6[14.6 A-02] --> T15[15 governance UI] --> C3{{16 Checkpoint S3}}
  end
  subgraph S4[S4: hosted calls and release]
    C3 --> T17[17 adapter + fake] --> T18_1[18.1 reservation/result] --> T18_2[18.2 release classifier] --> T18_3[18.3 release endpoints]
    T18_3 --> T19_1[19.1 drafting] --> T19_2[19.2 outbox] & T20[20 optional live demo]
    T19_2 --> C4{{21 Checkpoint S4}}
  end
  subgraph S5[S5: monitoring, MCP, views]
    C4 --> T22_1[22.1 monitor] --> T22_2[22.2 monitoring UI]
    C4 --> T23[23 MCP]
    T22_1 --> T24[24 views] --> T25[25 accessibility]
    T22_2 & T23 & T25 --> C5{{26 Checkpoint S5}}
  end
  subgraph S6[S6: operations and submission]
    C5 --> T27_1[27.1 admission] --> T27_2[27.2 reset CLI] --> T29[29 Dockerfile + runbook]
    C5 --> T27_3[27.3 A-03] & T28[28 perf harness]
    T27_2 & T27_3 & T28 & T29 --> T30[30 submission docs<br/>requires D-LIC] --> C6{{31 Final checkpoint}}
  end
```

Execution waves. Tasks in the same wave can proceed in parallel; every checkpoint is its own wave and gates the next slice.

```json
{
  "waves": [
    { "id": 1,  "tasks": ["1.1"] },
    { "id": 2,  "tasks": ["1.2", "1.3", "2.1", "3.1"] },
    { "id": 3,  "tasks": ["1.4", "2.2", "3.2", "3.3", "3.4", "4.1"] },
    { "id": 4,  "tasks": ["4.2", "6.1"] },
    { "id": 5,  "tasks": ["5.1"] },
    { "id": 6,  "tasks": ["5.2"] },
    { "id": 7,  "tasks": ["6.2"] },
    { "id": 8,  "tasks": ["6.3", "7.1", "7.4"] },
    { "id": 9,  "tasks": ["7.2"] },
    { "id": 10, "tasks": ["7.3", "8"] },
    { "id": 11, "tasks": ["9"] },
    { "id": 12, "tasks": ["10.1"] },
    { "id": 13, "tasks": ["10.2", "11.1"] },
    { "id": 14, "tasks": ["11.2", "11.3", "12.2"] },
    { "id": 15, "tasks": ["12.1"] },
    { "id": 16, "tasks": ["13"] },
    { "id": 17, "tasks": ["14.1"] },
    { "id": 18, "tasks": ["14.2", "14.3"] },
    { "id": 19, "tasks": ["14.4", "14.5"] },
    { "id": 20, "tasks": ["14.6"] },
    { "id": 21, "tasks": ["15"] },
    { "id": 22, "tasks": ["16"] },
    { "id": 23, "tasks": ["17"] },
    { "id": 24, "tasks": ["18.1"] },
    { "id": 25, "tasks": ["18.2"] },
    { "id": 26, "tasks": ["18.3"] },
    { "id": 27, "tasks": ["19.1"] },
    { "id": 28, "tasks": ["19.2", "20"] },
    { "id": 29, "tasks": ["21"] },
    { "id": 30, "tasks": ["22.1", "23"] },
    { "id": 31, "tasks": ["22.2", "24"] },
    { "id": 32, "tasks": ["25"] },
    { "id": 33, "tasks": ["26"] },
    { "id": 34, "tasks": ["27.1", "27.3", "28"] },
    { "id": 35, "tasks": ["27.2"] },
    { "id": 36, "tasks": ["29"] },
    { "id": 37, "tasks": ["30"] },
    { "id": 38, "tasks": ["31"] }
  ]
}
```

## Tasks

### S1: Smallest vertical slice

- [x] 1. Workspace, tooling and secret hygiene
  - [x] 1.1 Create the npm-workspaces monorepo
    - **Deliverable:**
      - Root `package.json` with workspaces `apps/server`, `apps/agent`, `apps/web`, `apps/mcp` and `packages/core`; shared `tsconfig.base.json`; `.nvmrc` (Node 22); `"engines": {"node": ">=22"}`.
      - Vitest, ESLint and Prettier configuration.
      - Scripts: `typecheck`, `lint`, `test`, `test:db`, `test:e2e`, `dev`, `build`.
      - No Python tooling.
    - **Dependencies:** none
    - **Verify:** `npm ci && npm run typecheck && npm run lint && npm run build`
    - **Accept:** a clean checkout installs and builds; each workspace exposes one placeholder test that Vitest discovers.
    - _Design: §1.1, §1.3_
  - [x] 1.2 Add project lint and boundary rules
    - **Deliverable:**
      - ESLint rules forbidding session-level advisory locks (`pg_advisory_lock(` and `pg_advisory_lock_shared(`).
      - A boundary rule: the release module may not import the model adapter.
      - A boundary rule: `apps/mcp` may not depend on `pg` or `kysely`.
      - `scripts/check-mcp-deps.mjs`, which walks the `apps/mcp` dependency tree in `package-lock.json` and scans `apps/mcp/src`, failing on `pg`, `kysely`, `@pgg/server`, a database URL or a driver import (design §2.6).
    - **Dependencies:** 1.1
    - **Verify:** `npm run lint`; `npm run check:mcp-deps`; a negative fixture file per rule must make lint fail (`npm run lint:selftest`); positive controls for the dependency check (`apps/mcp/src/check-mcp-deps.test.ts`, and `node scripts/check-mcp-deps.mjs --selftest`).
    - **Accept:** each rule rejects its negative fixture and passes on the real tree.
    - _Requirements: 22.2, 32.14; Design: §3.2.1, §3.7, §2.6_
  - [x] 1.3 Secret hygiene and environment template
    - **Deliverable:**
      - `.env.example` with empty placeholders for every secret, and non-secret local defaults (ports, origins, database host, port and name). Names, with separate credentials per database role: `PGG_OWNER_PASSWORD` (migrations only), `PGG_APP_PASSWORD` (the application role `pgg_app`), `PGG_OPERATOR_DB_PASSWORD` (the CLI role `pgg_operator`), `INTEGRATION_KEY`, `AGENT_INBOUND_KEY`, `DIGEST_KEY`, `SESSION_SECRET`, `MODEL_API_KEY`, `MODEL_BASE_URL`, `MODEL_NAME`, `PGG_OPERATOR_ID`, and the `SEED_PASSWORD_*` variables. Connection URLs are built from these variables and are never stored. `DATABASE_URL` is an optional override for the application connection only.
      - `scripts/check-secrets.mjs`, a repository-wide regex scan for key, token and private-key patterns, run by `npm run check:secrets`.
      - A pino logger configuration with redaction paths for `authorization`, `cookie`, `set-cookie` and `x-pgg-requester-session`.
      - `.gitignore` verified (already present).
    - **Dependencies:** 1.1
    - **Verify:** `npm run check:secrets`; unit test `logger.redaction` (planning addition) asserts that redacted headers never appear in output.
    - **Accept:** the scan passes on the repository and fails on a planted fake key in a temporary fixture; `.env.example` holds no secret values; a missing required secret stops startup with a message that names the variable (unit test `env.config`).
    - **Naming decision (S1 closeout):** the implemented `PGG_*` names are accepted in place of `DATABASE_URL` and `OPERATOR_DATABASE_URL`. `design.md` lines 230 and 910 still use the earlier names.
    - _Requirements: 17.1, 17.4; Design: §2.4_
  - [x] 1.4 CI workflow
    - **Deliverable:** `.github/workflows/ci.yml` running `npm ci`, `check:secrets`, `lint`, `typecheck`, `test`, and `test:db` against a `postgres:16` service. It has no deploy step and no secrets.
    - **Dependencies:** 1.1 to 1.3
    - **Verify:** `act`-free local equivalent `npm run ci:local`
    - **Accept:** the workflow file is valid YAML and `ci:local` runs the same steps locally.
    - **Verification status:** valid YAML and `ci:local` exit 0 are verified locally. The workflow has **NOT RUN** on GitHub Actions (no workflow result has been checked; the user later pushed the commits manually, which does not verify it). Tracked as V-02 in [Verification exceptions](#verification-exceptions-at-the-s1-checkpoint).
    - _Design: §10.2_

- [ ] 2. Database, roles and migrations
  - [ ] 2.1 Local PostgreSQL and least-privilege roles
    - **Deliverable:**
      - `docker-compose.yml` with a single `db` service (`postgres:16`). This is the only infrastructure.
      - Migration `0001_roles.sql` creating three roles:
        - an owner role, used for migrations only;
        - `pgg_app`, with no DDL, and only INSERT and SELECT on `audit_events`;
        - `pgg_operator`, for CLI use.
      - Role defaults: READ COMMITTED isolation and `idle_in_transaction_session_timeout = 10s`.
    - **Dependencies:** 1.1
    - **Verify:** `docker compose up -d db && npm run db:migrate && npm run test:db -- db.roles` (planning addition: asserts the grants and defaults per role)
    - **Accept:** `pgg_app` can't create tables or update or delete audit rows; the role defaults are visible in `pg_roles` and `pg_db_role_setting`.
    - **Verification status:** the role, grant and default checks (`db.roles`, 7 tests) pass against the project-local PostgreSQL 17 cluster. The Docker acceptance condition (`docker compose up -d db`, then migrate and test) is **NOT RUN**: the Docker daemon was not running and was not started. `docker-compose.yml` is written and parses as YAML. **This task stays unchecked until V-01 is run.** *Update:* V-01 was run on commit `48d5022` (compose database and image, through an isolation override), but the `db.roles` tests and the permission probes were not run against that database, so **this task stays unchecked**. Tracked in [Verification exceptions](#verification-exceptions-at-the-s1-checkpoint).
    - _Requirements: 16.1, 17.4; Design: §3.2.2, §3.2.5, §7.1_
  - [x] 2.2 Core schema migrations for S1
    - **Deliverable:** migrations for:
      - `system_state`;
      - `accounts`, `sessions`, `integrations`, `requester_session_refs`;
      - the registry and policy tables (marked (G));
      - `action_requests` (status CHECK), `idempotency_mappings` (scoped primary key, deferred foreign key), `decisions`;
      - `audit_events`, with an identity `seq` and a trigger rejecting UPDATE, DELETE and TRUNCATE;
      - the fixture tables `support_tickets_demo`, `product_kb_demo`, `hr_records_demo`, `refund_requests_demo` (unique `request_id`) and `customer_messages_demo`;
      - the exclusive-L1 protocol trigger on every (G) table;
      - the transition-guard function for Action Request status.
    - **Dependencies:** 2.1
    - **Verify:** `npm run db:migrate && npm run db:migrate:down && npm run db:migrate`; `npm run test:db -- A-04`
    - **Accept:** migrations run up, down and up cleanly (`migrations.updown` test, on a throwaway database). A-04 has two parts, each with executable coverage:
      - (i) direct UPDATE, DELETE and TRUNCATE using the app role are rejected by PostgreSQL. This rejection is not itself recorded as an application Audit Event.
      - (ii) an attempt observed by the application is rejected, its transaction is rolled back, and a sanitized rejection event is recorded in a fresh transaction (R16.2, scope "through the System").
    - **Scope decision (S1 closeout):** R16.2 covers attempts through the application. Direct SQL outside the application is outside this recording guarantee. Attribution is `application` for internal attempts; a future user-originated path must pass the trusted authenticated actor. See `docs/implementation-notes.md`, "R16.2". No todo remains.
    - **Dependency note:** 2.1's Docker acceptance is outstanding (V-01). The schema work here ran on the project-local cluster and does not depend on it.
    - _Requirements: 1.3, 15.2, 15.8, 16.1 to 16.3, 16.8, 31.1, 31.2, 34.4; Design: Data Models, §3.2.3, §5.1, §7.1_

- [x] 3. Core package: deterministic governance logic
  - [x] 3.1 Shared schemas, reason codes and precedence
    - **Deliverable:** in `packages/core`:
      - Zod schemas for the action-request body (unknown fields rejected) and for the seed configuration document;
      - the reason-code enum, matching the glossary;
      - the R33.1 to R33.4 precedence tables as ordered arrays;
      - deterministic explanation templates keyed by primary code, with generic templates for lifecycle codes.
    - **Dependencies:** 1.1
    - **Verify:** `npm test -w packages/core -- precedence schemas`
    - **Accept:** unit tests confirm each precedence array matches the requirement order, and that lifecycle templates contain no status values, reasons or timestamps.
    - _Requirements: 10.3, 11.12, 11.14, 33.1 to 33.6; Design: §4.6_
  - [x] 3.2 Canonical Material Parameters and keyed digest
    - **Deliverable:**
      - RFC 8785 canonicalization of the Material Parameters object, following the DES-D1 inclusion and exclusion rules;
      - `HMAC-SHA-256` digest with `digest_key_id`.
    - **Dependencies:** 3.1
    - **Verify:** `npm test -w packages/core -- digest`. This covers fast-check properties: canonical-form invariance under key order; excluded fields (session reference, timestamps, Correlation ID, idempotency key, transport metadata) don't change the digest; any change to an included field does.
    - **Accept:** properties are implemented; NFC and minor-unit normalization are covered by unit cases.
    - _Requirements: 10.7, 13.3, 34.5; glossary "Material Parameters"; Design: §5.2_
  - [x] 3.3 Redaction module
    - **Deliverable:**
      - A redaction module driven by an allowlist: only PUBLIC and INTERNAL values pass, SENSITIVE and RESTRICTED values become `{field, classification}`, and credentials and tokens are always dropped.
      - Helpers for audit payloads, response DTOs, export and the logger.
    - **Dependencies:** 3.1
    - **Verify:** `npm test -w packages/core -- Q-02`
    - **Accept:** Q-02 (property test: seeded SENSITIVE and RESTRICTED values never appear in outputs) is implemented at the module level. It is extended to HTTP, export and MCP surfaces in tasks 7.4, 16.2 and 18.3.
    - _Requirements: 17.1, 17.2, 17.5, 17.6; Design: §7.3_
  - [x] 3.4 Policy engine for intake checks
    - **Deliverable:**
      - The pure function `evaluate(request, trustedContext, registrySnapshot, policySnapshot, now)`;
      - Findings for: registration, lifecycle, version, use-case status, category suspension, purpose, PROHIBITED fields, dataset and tool linkage and Permission, and high-impact classification;
      - Applicable Rule Set and Rule Scope values.
    - **Dependencies:** 3.1
    - **Verify:** `npm test -w packages/core -- Q-01 policy`
    - **Accept:** Q-01 (random requests matching several deny rules: primary code is the first in R33 order, all Findings are recorded, results are deterministic) is implemented; table-driven unit cases cover each Finding.
    - _Requirements: 5.10, 7.4, 7.5, 8.1 to 8.7, 8.12, 10.4 to 10.6, 11.2, 11.3, 24.8, 30.11, 33.7; Design: §4.6_

- [x] 4. Seed configuration and operator seed command
  - [x] 4.1 Synthetic governance seed
    - **Deliverable:** `config/governance.seed.json`, synthetic and with no secrets, containing:
      - the eight demo accounts (usernames and roles only);
      - the SupportRefundAgent v1.0 agent, integration and use case, with all four owners;
      - datasets with field classifications. `hr_records_demo` is not linked, and the demo HR request asks for no PROHIBITED field. The refund amount, currency and target ID are INTERNAL.
      - tools with operation types and risk levels, Permissions, policy rules (exact or `*` scopes), and Recorded Inventory entries for model, vendor and integration;
      - fixture rows labeled synthetic.
    - **Dependencies:** 3.1
    - **Verify:** `npm test -w packages/core -- seed.schema` validates the seed and rejects deliberately broken copies, including missing fields, an owner set to an agent principal, and partial-wildcard scopes.
    - **Accept:** the seed validates, and each broken copy fails with field-level errors.
    - _Requirements: 1.1, 1.2, 2.1 to 2.5, 2.8, 3.1 to 3.3, 4.1 to 4.4, 5.1 to 5.4, 5.9, 6.1 to 6.3, 23.1 to 23.3, 23.7, 23.20, 24.1, 24.2, 24.10, 30.1, 30.2; Design: §2.3, §9.1_
  - [x] 4.2 `operator seed` CLI command
    - **Deliverable:** `apps/server/src/operator.ts seed --config …`. It:
      - connects as the `pgg_operator` role using `PGG_OPERATOR_DB_PASSWORD` (never the application or owner credential) and refuses to run without `PGG_OPERATOR_ID`;
      - reads passwords only from environment variables and hashes them with argon2id;
      - stores only hashes of keys;
      - creates the environment generation and digest key ID;
      - writes the first audit event with the operator identity.
    - **Dependencies:** 2.2, 4.1
    - **Verify:** `npm run test:db -- operator.seed` (planning addition): no plaintext password or key in any table; the generation is set; the first audit event names the operator.
    - **Accept:** a fresh database can be seeded reproducibly from `.env` values.
    - _Requirements: 15.3, 17.4, 24.10, 29.26; Design: §2.3, §2.4, §8.2_

- [x] 5. Authentication and trusted context
  - [x] 5.1 Human login, session cookie and CSRF
    - **Deliverable:**
      - `POST /api/v1/login`, `POST /api/v1/logout` and `GET /api/v1/session`;
      - the `__Host-pgg_session` cookie (HttpOnly, Secure, SameSite=Strict), with the localhost development exception only;
      - session rotation at login, idle and absolute timeouts;
      - CSRF synchronizer token plus Origin check; JSON-only state-changing endpoints;
      - login rate limit with the IP held in memory only;
      - CSP and security headers.
    - **Dependencies:** 2.2, 4.2
    - **Verify:** `npm run test:db -- B-02 session`
    - **Accept:** B-02 (missing or wrong CSRF token, foreign Origin, or non-JSON content type is rejected with nothing changed) is implemented; cookie attributes are asserted on the response.
    - _Requirements: 9.2, 9.6, 9.7, 9.9, 9.10, 17.5, 24.6, 24.7; Design: §2.5_
  - [x] 5.2 Integration key and Requester Session Reference
    - **Deliverable:**
      - Gateway authentication by integration bearer key, with only the hash stored;
      - Requester Session Reference issuance in `/api/v1/demo/chat`, bound to the account, integration and generation, with a 15-minute expiry and only the hash stored;
      - the server-to-agent relay over the internal route, authenticated by `AGENT_INBOUND_KEY`;
      - validation of issuer, expiry, requester, integration binding and generation on every submission;
      - body identity fields checked against authentication.
    - **Dependencies:** 5.1
    - **Verify:** `npm run test:db -- N-01` *(planning addition: authentication failures)* covering:
      - no or wrong integration key gives 401, unevaluated and audited when writable;
      - a body `agent_id` or `user_id` that mismatches gives CALLER_IDENTITY_MISMATCH;
      - an expired, forged or wrongly bound reference, or a bare user ID, gives GOVERNANCE_CONTEXT_INCOMPLETE with no idempotency mapping;
      - a reference issued in another Environment Generation gives ENVIRONMENT_GENERATION_MISMATCH without evaluation and with no idempotency mapping (R34.19; R33.1 lists it before GOVERNANCE_CONTEXT_INCOMPLETE);
      - a human session cookie presented to the Gateway is rejected.
    - **Accept:** N-01 is implemented; the reference never appears in a browser-visible response.
    - _Requirements: 1.6, 8.10, 9.1, 9.3 to 9.5, 9.8, 9.11, 9.12, 10.11, 34.17; Design: §1.4, §2.1_

- [x] 6. Idempotent action intake with same-call local read and denial
  - [x] 6.1 Transaction helpers and lock protocol foundation
    - **Deliverable:**
      - `withExecutionTx(kind, fn)` and `withGovernanceTx(fn)`: the first statement takes L1 in shared or exclusive mode; they set `SET LOCAL` timeouts per design §3.2.5; they track the mode in `AsyncLocalStorage`; nesting throws.
      - A startup assertion that governed transactions run at READ COMMITTED.
      - SQLSTATE-to-result mapping per design §3.2.6.
    - **Dependencies:** 2.2
    - **Verify:** `npm run test:db -- tx.helpers` (planning addition): nesting throws; the L1 mode is visible in `pg_locks`; the timeouts are applied; each error class maps correctly.
    - **Accept:** the helpers are the only exported way to open a governed transaction.
    - _Requirements: 13.15, 31.9; Design: §3.2.1 to §3.2.6_
  - [x] 6.2 `POST /gw/v1/actions` (T_intake)
    - **Deliverable:** the intake transaction per design §3.3:
      - checks maintenance and generation;
      - inserts the idempotency mapping first with `ON CONFLICT DO NOTHING` (deferred foreign key), resolving a conflict by digest, or ACTION_IN_PROGRESS on lock timeout;
      - evaluates, then inserts the request, initial Decision (all Findings) and audit events;
      - DENY gives DENIED; UNKNOWN gives INCOMPLETE;
      - a same-call ALLOW Local Governed Read returns the records only after commit, with data-access evidence and `Cache-Control: no-store`;
      - the `attempt_id` is recorded.
    - **Dependencies:** 3.2, 3.4, 5.2, 6.1
    - **Verify:** `npm run test:db -- C-02 P-02 A-01 intake`
    - **Accept:** C-02, P-02 and A-01 are implemented:
      - C-02: 20 parallel same-key, same-parameter intakes give one request; the others resolve to it or get ACTION_IN_PROGRESS.
      - P-02: the same key with changed parameters gives IDEMPOTENCY_KEY_CONFLICT with no evaluation.
      - A-01: audit insert revoked during intake leaves no request, no mapping and no effect, and returns a response-only error.
      - Integration cases: the ticket read returns records; the HR request returns DENY with primary code DATASET_ACCESS_NOT_APPROVED; an unpermitted tool gives TOOL_ACCESS_NOT_APPROVED; a PROHIBITED field gives PROHIBITED_FIELD_REQUESTED; missing governance context gives UNKNOWN_OR_INCOMPLETE; a policy-engine failure gives POLICY_EVALUATION_FAILED; an unregistered tool is denied.
    - _Requirements: 10.1 to 10.10, 10.12, 11.1, 11.3 to 11.15, 15.1 to 15.6, 15.11 to 15.13, 16.4 to 16.6, 23.5, 23.7, 23.12 to 23.14, 31.3 to 31.5, 31.15, 31.19, 32.18, 34.1 to 34.6, 34.9, 34.20; Design: §3.3, §5.1 to §5.3_
  - [x] 6.3 Status lookups and matching-retry responses for reads
    - **Deliverable:**
      - `GET /gw/v1/actions/{id}/status` and `GET /gw/v1/actions/by-key/{key}/status`: integration plus requester authentication; scope isolation; status DTO only; identical not-found responses; lifecycle-detail limits.
      - Matching-retry resolution for EXECUTED reads (status only) and terminal statuses.
    - **Dependencies:** 6.2
    - **Verify:** `npm run test:db -- P-05`
    - **Accept:** P-05 (a completed read retried or looked up returns no records) is implemented.
    - _Requirements: 14.8, 31.16, 34.8, 34.10, 34.14 to 34.16; Design: §5.4_

- [x] 7. Agent and browser for the S1 flow
  - [x] 7.1 Deterministic SupportRefundAgent v1.0 (read and deny paths)
    - **Deliverable:** `apps/agent` with:
      - a scripted intent router ("answer ticket", "look up HR record");
      - idempotency-key generation (UUIDv7) retained per intended operation until its outcome is known;
      - Gateway client;
      - no database dependency.
    - **Dependencies:** 6.2
    - **Verify:** `npm test -w apps/agent`. Unit cases: the same intent retry reuses the key; a new intent gets a new key; a timeout leads to a status query instead of a blind resubmit.
    - **Accept:** the agent has no `pg` or Kysely import, which lint (task 1.2 pattern) checks.
    - _Requirements: 31.17, 34.21; Design: §2.1, Components_
  - [x] 7.2 Minimal web UI: login, demo console, request timeline
    - **Deliverable:** a React and Vite SPA with:
      - login page and demo console (as `demo-requester`);
      - a per-request timeline list view ordered by `seq` (actor, action, decision, primary code, policy version);
      - plain-language decision text;
      - loading, empty and error states;
      - dark theme baseline.
    - **Dependencies:** 5.1, 6.2, 7.1
    - **Verify:** `npm run test:e2e -- s1-flow` *(planning addition)*: log in, ask for the ticket (ALLOW, records shown), ask for the HR record (DENY with explanation), and open the timeline showing both requests.
    - **Accept:** the S1 flow works end to end in a local browser.
    - _Requirements: 11.10, 15.9, 20.2, 20.4, 20.5, 21.3; Design: §9.1, §9.2 steps 1 to 3_
  - [x] 7.3 Browser credential exposure check
    - **Deliverable:** a Playwright test plus a bundle scan for secret patterns, cookie flags, and the absence of integration keys, Requester Session References, MCP tokens and provider keys in JavaScript-reachable data.
    - **Dependencies:** 7.2
    - **Verify:** `npm run test:e2e -- B-01`
    - **Accept:** B-01 is implemented.
    - _Requirements: 9.2, 9.9, 17.1; Design: §2.1, §2.5_
  - [x] 7.4 Redaction at HTTP surfaces (S1 scope)
    - **Deliverable:** response DTO serializers for the Gateway and human API built on the 3.3 module.
    - **Dependencies:** 3.3, 6.2
    - **Verify:** `npm run test:db -- Q-02.http`
    - **Accept:** Q-02 is extended to S1 endpoints and logs.
    - _Requirements: 17.1, 17.2; Design: §7.3_

- [x] 8. Reproducible local startup and setup docs (S1)
  - **Deliverable:**
    - `README.md` setup section: prerequisites (Node 22, Docker for PostgreSQL), `cp .env.example .env`, how to generate local secrets (`npm run gen:secrets`, which writes to `.env` only), `docker compose up -d db`, `npm run db:migrate`, `npm run seed`, `npm run dev`.
    - The demo accounts, with the note that passwords come from `.env`.
    - A note that no Python is required.
  - **Dependencies:** 4.2, 7.2
  - **Verify:** follow the README on a clean clone: `npm ci && docker compose up -d db && npm run db:migrate && npm run seed && npm run dev`, then the manual S1 flow.
  - **Accept:** a reviewer can reproduce the S1 flow from the README alone.
  - **Verified differently (S1):** followed on a clean copy of the tracked files (no `node_modules`, `.env` or `.local`) using the project-local PostgreSQL cluster in place of `docker compose up -d db`, because the Docker daemon was not running. The Docker path is **NOT RUN** (V-01).
  - _Requirements: 24.10; Design: §1.1, §8.2_

- [x] 9. **Checkpoint S1: human review** (accepted with documented verification limitations)
  - **Status:** S1 is accepted as a working vertical slice by the reviewer's decision at the S1 closeout. **This is not a claim that every S1 acceptance condition was verified.** The conditions that were not run are listed in [Verification exceptions](#verification-exceptions-at-the-s1-checkpoint) below, and they do not block S1 acceptance.
  - **Reviewed and verified by execution** (final `npm run ci:local`, exit 0):
    - The S1 browser flow and the timeline: 6 Playwright tests pass in Chromium, including B-01, against a separate `pgg_e2e` database.
    - Tests C-02, P-02, P-05, A-01, A-04 (parts i and ii), Q-01, Q-02, B-01, B-02 and N-01 are implemented and were run. Q-01 is in `@pgg/core`.
    - Unit tests: core 55, agent 22, mcp 13, server 15, web 5 (110 passed). Server DB tests: 125 passed, 0 failed, 0 todo, against a separate `pgg_test` database.
    - `check:secrets` and `check:mcp-deps` (each with a self-test), `lint`, `lint:selftest`, `typecheck` and `build` pass. `.env.example` holds empty placeholders for every secret and non-secret local defaults only.
  - **Not verified (see the exceptions):** Docker Compose startup (V-01, which keeps task 2.1 unchecked) and the remote GitHub Actions run (V-02).
  - **Next:** S2 starts only on a separate instruction.

#### Verification exceptions at the S1 checkpoint

| ID | Item | Status | Needed before claiming it | Tasks affected |
| --- | --- | --- | --- | --- |
| V-01 | Docker Compose startup (`docker compose up -d db`, then migrate, seed and run) | **VERIFIED (complete) on commit `48d5022`, with a documented isolation override.** Check A ran the README application steps on the host with Compose providing PostgreSQL; check B ran the deployment image on a fresh, separate disposable volume. Both applied migrations 0001 to 0010 and seeded eight accounts, against a throwaway database `pgg_docker_check` (the repository compose file hardcodes `pgg_dev`, so a temporary override outside the repository was used; the command as written was not run). See `docs/implementation-notes.md`, "V-01: Docker verification". *Earlier status, kept for the record:* NOT RUN (the Docker daemon was not running). | Done: the README steps were run with Docker in place of the project-local cluster, on a free port (55442), and the result was recorded. This closes V-01 only. It does not close task 2.1, the performance run, the clean-clone demo, the accessibility pass, D-LIC, or the `pgg_dev` migrations and seed. | 2.1 (stays unchecked: `db.roles` and the permission probes were not run), 8 (verified on the local cluster, and the README steps were also run against the Compose database) |
| V-02 | Remote GitHub Actions run of `.github/workflows/ci.yml` | **VERIFIED REMOTELY (complete) on the corrected revision `6de50a1`.** The workflow `ci` ran on GitHub Actions for the push to `main` at commit `6de50a1498cef9a0187f033740f69821a9632b51` (run 44544021731): status completed, conclusion success, with both required jobs, `test` and `e2e`, successful. Details and the earlier failed run are in `docs/implementation-notes.md`, "V-02: the remote workflow result". *Earlier status, kept for the record:* NOT RUN / unverified (the commits were pushed manually and no result had been checked); the first run, 43838227476 on `8ba695e`, failed in `e2e` and was then corrected. | Done: a workflow result was reviewed. This closes V-02 only. It does not close V-01 (Docker), the performance run, a clean-clone demo, the accessibility pass, D-LIC or any other open item. | 1.4 (local equivalent and remote run both verified) |

Neither exception blocks S1 acceptance. Neither is cleared by starting Docker or pushing for that purpose alone; both need your approval.

---

### S2: Refund approval, atomic local effect and receipts

- [x] 10. Approval tasks and decisions
  - [x] 10.1 Migrations and T_decide
    - **Deliverable:**
      - Migrations for `approval_tasks`, `approvals` (unique `request_id`; a trigger rejects approver = requester), `execution_attempts` and `operation_receipts`.
      - The `REQUIRE_APPROVAL` branch of T_intake: AWAITING_APPROVAL plus a PENDING task; a task-creation failure rolls back the intake.
      - `POST /api/v1/approval-tasks/{id}/decision` (T_decide, shared L1, then L2, then the task row), with the R33.2 precedence, current-role eligibility, redacted parameter display, digest echo, the PARAMETERS_NOT_VISIBLE block, and expiry from server time.
    - **Dependencies:** S1
    - **Verify:** `npm run test:db -- C-05 approval`
    - **Accept:** C-05 is implemented: concurrent APPROVE decisions, and APPROVE racing an invalidation, produce exactly one winner, and the loser gets APPROVAL_TASK_NOT_PENDING or APPROVAL_INVALIDATED. Integration cases cover REQUESTER_CANNOT_APPROVE, APPROVER_NOT_ELIGIBLE, REJECT leading to DENIED, and an expired task.
    - **S2 verification (run):** `C-05.approval.test.ts`, 28 tests: intake routing and rollback (R12.23), R33.2 order (checked by mutation), requester and role separation, agent principal, digest echo, parameter visibility, expiry, REJECT, concurrent APPROVE and APPROVE/REJECT, APPROVE racing an invalidation in both orders, audit failure, lock timeout, and the queue. **Not S2:** the invalidations in the race tests come from a test helper that takes the exclusive lock like T_govern; the real invalidation paths and fan-out are S3.
    - **S2 amendments (approved at S2 start):**
      - Migration `0003` adds the four tables and the minimum grants (the app role gets INSERT and SELECT on `refund_requests_demo` only). The seed gains the minimum Permission for `refund_request_tool`; `pgg_dev` is then reset, migrated and seeded, guarded to `127.0.0.1:55432/pgg_dev`.
      - `GET /api/v1/approval-tasks`: fresh session authorization, bounded results (at most 50), only the fields the queue needs, filtered by the caller's current eligibility. Task access and every decision are authorized independently of the list.
      - The decision order follows the R33.2 text: agent principal, expiry, invalidation, not pending, blocked, requester, role, digest, parameter visibility.
      - Audit-failure test: with audit INSERT revoked, a decision leaves the task PENDING, the request AWAITING_APPROVAL, and returns no success.
      - C-05's "racing an invalidation" uses a test helper that follows the T_govern lock protocol. S3's endpoints, fan-out and sweeper are not built.
    - _Requirements: 6.6, 6.7, 12.1 to 12.15, 12.19 to 12.21, 12.23, 12.24, 14.7, 33.2; Design: §4.2, §4.3, Data Models_
  - [x] 10.2 Approval queue UI
    - **Deliverable:** an approval queue grouped by owner and risk tier, showing redacted INTERNAL refund parameters, the Requester and the expiry. Approve and reject controls are hidden for the Requester, with the reason shown. The next required action is shown on REQUIRE_APPROVAL decisions.
    - **Dependencies:** 10.1
    - **Verify:** `npm run test:e2e -- s2-approval` *(planning addition)*: `demo-requester` can't approve (REQUESTER_CANNOT_APPROVE); `demo-business-owner` approves.
    - **Accept:** R23 steps 4 and 5 work in the browser.
    - **S2 verification (run):** `e2e/s2-approval.spec.ts`, 2 tests in Chromium with separate browser contexts: the requester sees only a no-controls task, an unrelated role sees nothing, the Business Owner approves or rejects.
    - **Expiry (closeout):** `expiry.test.ts`, 7 tests, with server-controlled time. Task period 24 h from creation, approval period 60 min from APPROVE, one millisecond before and exactly at expiry for both, and never extended by polling, retries, refused or failed decisions, or an agent restart. Mutating `<=` to `<` fails the boundary tests.
    - **Configured periods (final closeout):** R12.9 and R12.10 say "configured", so both periods are validated startup configuration: `PGG_APPROVAL_VALIDITY_MINUTES` (default 60, counted from the APPROVE transaction) and `PGG_APPROVAL_TASK_EXPIRY_HOURS` (default 24, counted from the creating transaction). Each period's `expires_at` is stored when the row is created, so a restart with other values never rewrites an existing one. No configuration UI, live update or S3 configuration subsystem. `expiry.config.test.ts` (6 tests: non-default values, exact boundaries, restart with different values) and 18 more cases in `env.config.test.ts` (units, defaults, invalid values).
    - _Requirements: 12.3, 12.12, 12.14, 20.3, 23.8, 23.18, 23.19; Design: §9.1, §9.2_

- [x] 11. Execution Commit Point and operation receipts
  - [x] 11.1 `POST /gw/v1/actions/{id}/execute` (T_commit and T_close)
    - **Deliverable:** per design §3.4:
      - L2 with `NOWAIT`, giving ACTION_IN_PROGRESS on conflict;
      - eligibility checks in R33.3 order;
      - full revalidation with a Re-evaluation Record;
      - intent audit insert, approval consumption, fixture write, EXECUTED, Execution Evidence, attempt row, and the minimal Operation Receipt row, in one transaction;
      - T_close for revalidation failure (DENIED or EXPIRED) and deterministic failure (FAILED, approval INVALIDATED and not consumed);
      - transient rollback leaves the request AUTHORIZED.
    - **Dependencies:** 10.1
    - **Verify:** `npm run test:db -- C-01 C-06 C-07 K-01 R-01 R-02 P-01`
    - **Accept:** C-01, C-06, C-07, K-01, R-01, R-02 and P-01 are implemented.
    - **S2 verification (run):** `C-01.execute.test.ts` (25), `K-01.crash.test.ts` (1). C-01 with 20 parallel executes, P-01, every revalidation failure closing through T_close, R-01, R-02, the audit-failure rollback, C-06 with a real deadlock (the commit point is the victim, as PostgreSQL's detection order dictates) and C-07 with real lock timeouts. K-01 SIGKILLs a child process, and the test asserts from PostgreSQL that the child's transaction was still open with no COMMIT received. **Not S2:** the governance-mutation half of C-07 and every cause of revalidation failure that S3 creates (suspension, owner change, permission revoke) are exercised by direct state changes under the exclusive lock, not by S3 endpoints.
    - **S2 amendments (approved at S2 start):**
      - `/execute` derives the applicable Approval from the stored request and accepts no business parameters. An optional `approval_id` is accepted only because R14.3, R14.4 and test P-01 need it: it is validated against its exact request binding and is never authority by itself.
      - Audit-failure test: with audit INSERT revoked, `/execute` rolls back the effect and the approval consumption, leaves the request AUTHORIZED with no refund row, and returns neither success nor a receipt.
      - Fault injection is test-only (a Kysely driver wrapper and child processes under `apps/server/test/`), with no production failpoints, and lint forbids production code from importing it. K-01 stops the child before COMMIT is forwarded and checks that in PostgreSQL. The committed-but-response-lost case (K-02) is separate. C-06 and C-07 use real PostgreSQL contention. The governance-mutation half of C-07 belongs to S3.
    - _Requirements: 13.1 to 13.11, 14.1 to 14.6, 14.9, 16.4, 16.5, 23.9 to 23.11, 24.3, 24.5, 28.4 (reused in S4), 31.6, 31.7, 31.9 to 31.14, 33.3; Design: §3.4, §3.5, §3.2.6_
  - [x] 11.2 Uncertain-commit reconciliation
    - **Deliverable:** after an ambiguous COMMIT error, the server looks up `attempt_id` on a fresh connection, re-checks once with a bound, and otherwise returns `outcome_unconfirmed` (504). There is no further attempt until a status read confirms the committed state. The agent's timeout path queries status by ID or key.
    - **Dependencies:** 11.1, 7.1
    - **Verify:** `npm run test:db -- K-02`
    - **Accept:** K-02 is implemented: a commit whose response is dropped is followed by a same-key resubmission and a key lookup; both give ACTION_ALREADY_EXECUTED, and there is still one fixture row.
    - **S2 amendment (approved at S2 start):** the reconciliation also covers T_intake
    - **S2 verification (run):** `K-02.reconcile.test.ts`, 6 tests: committed-but-unacknowledged execute, intake read, and intake refund; and two unresolved outcomes (execute and intake) where COMMIT is still in flight, which answer `outcome_unconfirmed`, never success, then `ACTION_IN_PROGRESS`, then resolve to one effect. With the intake reconciliation disabled, two of them fail, so they do catch the S1 gap. (R31.8, design §3.6), which S1 did not do: it returned `outcome_unconfirmed` straight away. A missing `attempt_id` right after a connection failure is not proof of rollback, so an unresolved result stays `outcome_unconfirmed` with bounded waits, never reports success without durable evidence, and never repeats an effect. Regression tests: committed-but-unacknowledged intake, and an outcome that cannot yet be resolved. No hosted-model reservation work (S4).
    - _Requirements: 31.8, 31.17, 34.6, 34.7; Design: §3.6_
  - [x] 11.3 Retry contract for local writes
    - **Deliverable:**
      - Matching-retry and execute-retry responses for EXECUTED writes return the stored minimal Operation Receipt (request ID, outcome reference, operation type, completion timestamp, completion status, optional synthetic target ID) with `Cache-Control: no-store`, after the R33.4 recheck.
      - If the caller is no longer authorized, only permitted status metadata is returned.
      - Lookups never return the receipt.
    - **Dependencies:** 11.1, 6.3
    - **Verify:** `npm run test:db -- H-03 H-04 H-10 H-02.write P-03 P-04`
    - **Accept:** H-03, H-04, H-10, the write cases of H-02, P-03 and P-04 are implemented. One added assertion *(planning addition)*: the status lookup for the same EXECUTED write returns no receipt body, which documents behavior 1 above.
    - **S2 verification (run):** `H-03.receipts.test.ts`, 15 tests (11 at first, 4 added at the S2 closeout for the withheld-receipt path): byte-equal receipts, a Re-evaluation Record and Audit Event per retry, H-04 for revoked permission and suspended agent, lookups never returning a receipt, H-02, H-10, P-03 across two integrations, P-04, and no receipt when the recheck cannot be recorded or the engine fails.
    - **S2 amendment (approved at S2 start):** a matching retry or `/execute` retry returns the redacted receipt only after fresh authentication and the R33.4 recheck. "No new evidence" in H-03 means no new Execution Evidence and no second effect. It does not skip the authorization check or the Audit Event that R14.5 requires.
    - _Requirements: 14.5, 14.8, 32.18, 34.2, 34.7, 34.8, 34.11, 34.14 to 34.16, 34.22; Design: §5.4, §12.3_

- [x] 12. Agent refund flow and evidence export
  - [x] 12.1 Agent refund intent
    - **Deliverable:** the "refund £12.50 for TCK-1042" intent: submit, poll status, call `/execute` after AUTHORIZED, and reconcile on timeout.
    - **Dependencies:** 11.2
    - **Verify:** `npm test -w apps/agent -- refund`; `npm run test:e2e -- s2-refund` *(planning addition)* covering R23 steps 4 to 6 (one row in `refund_requests_demo`, EXECUTED with an ALLOW Re-evaluation Record).
    - **Accept:** the refund completes once, end to end.
    - **S2 verification (run):** `apps/agent/test/refund.test.ts` (26) and `e2e/s2-refund.spec.ts` (2), plus the manual flow against `pgg_dev` described at checkpoint 13. Covers handle scoping, refreshed sessions, multiple pending refunds, cross-account and generation isolation, original key and body reuse, and status-before-resubmit. **Limit:** pending refunds live in the agent's memory only.
    - **S2 amendment (approved at S2 start): pending-refund correlation.** The server adds `requester_handle` to the internal server-to-agent hop: an HMAC over the environment generation, the integration and the requester account, keyed by a dedicated `REQUESTER_HANDLE_SECRET` that only the server holds. It is correlation metadata only: never an authorization token, never sent to the browser or in a public response, and not part of the Material Parameters digest (D1). Every poll, execute and receipt retry still authenticates with a fresh Requester Session Reference. The agent keys each pending operation by handle **and** its original request ID and idempotency key. "Check my refund" with several pending operations asks the user to choose. A retry reuses the original key and parameters and never creates a replacement refund.
    - _Requirements: 15.10, 23.8, 23.9, 23.17, 31.17; Design: §9.2_
  - [x] 12.2 Per-request evidence export
    - **Deliverable:** `POST /api/v1/requests/{id}/export` (Auditor or Administrator). Its output:
      - versioned, redacted JSON (`schema_version: "evidence-bundle/1"`), labeled as a synthetic internal governance evidence record;
      - the digest and key ID but never the key, with a note that the digest can't be recomputed from redacted content;
      - all Findings, Re-evaluation Records and approvals;
      - unknown or missing outcomes marked explicitly.

      The export is audited, sent with `Cache-Control: no-store`, and never written to public or static paths.
    - **Dependencies:** 11.1
    - **Verify:** `npm run test:db -- export.contract` *(planning addition)*: role check, redaction, required fields, label, no key, audit event.
    - **Accept:** R23 step 7 works.
    - **S2 verification (run):** `export.contract.test.ts`, 7 tests, and the browser export in `s2-refund`. Role check, redaction, required fields, label, no key, explicit unknown outcomes, an audit event per export, no bundle when the audit write fails, never written to a public path.
    - _Requirements: 19.1 to 19.7, 23.16, 25.1; Design: §5.2, §9.2, §13 notes items 2 and 3_

- [x] 13. **Checkpoint S2: human review** (accepted with documented limitations and verification exceptions)
  - Review: the full refund flow with separated accounts; the receipt-retry behavior and the lookup status-only behavior; tests C-01, C-05 to C-07, K-01, K-02, R-01, R-02, P-01, P-03, P-04, H-02 (write), H-03, H-04 and H-10 implemented.
  - **Run results** (final `npm run ci:local`, exit 0, log `.local/logs/ci-s2-final.txt`): unit 260 (core 55, agent 81, mcp 13, server 106, web 5); server DB tests **224 passed in 21 files**; e2e 11 (S1 6, S2 5) in Chromium against `pgg_e2e`. Every S1 test still passes. The earlier 204-test DB suite had been stable over three runs.
  - **`operator.seed.test.ts` timeouts (recorded as observed).** After that CI run, a separate `npm run test:db` (retained log `.local/logs/db-final-2.txt`) ended with 223 passed and 1 failed: "stores no plaintext password or key in any table" timed out at its 30000 ms limit. A rerun of that file alone (output not retained as a file) timed out the same way. The load average was 120 to 210 at the time. After a 90 second wait with the load average at about 30, that file passed (9 of 9, output not retained as a file), and the next full `npm run test:db` (retained log `.local/logs/db-final-3.txt`) passed 224 of 224 in 21 files. **Load is correlated with the timeouts but is not established as the cause.** The test is slow by construction (about 300 separate connections, one per table and secret pair) and it was not changed, and its timeout was not raised. A narrow improvement is proposed in the S3 preflight.
  - **Accepted at this checkpoint:**
    - An explicit "New refund ..." is required whenever the agent holds no matching pending operation (it cannot tell a first request from one whose memory it lost). Retry-like and check wording never create anything.
    - An approved but not yet executed refund whose agent memory is lost cannot be executed through the agent in this MVP. Its approval lapses on its own. This is documented, not hidden.
    - Configured expiry periods (`PGG_APPROVAL_VALIDITY_MINUTES`, default 60, from APPROVE; `PGG_APPROVAL_TASK_EXPIRY_HOURS`, default 24, from creation), stored at creation and never rewritten.
    - The 10-year defensive upper bound on those two values (a choice made during implementation, not from the requirements).
  - **Not verified, carried over:** V-01 Docker Compose startup and V-02 remote GitHub Actions stay **NOT RUN / unverified**. The user pushed the commits manually, which does not verify the workflow. See [Verification exceptions](#verification-exceptions-at-the-s1-checkpoint).
  - **S2 limitations:** invalidation sources, the expiry sweeper and governance endpoints are S3 and were simulated by test helpers; until the sweeper exists, an untouched expired task keeps its stored status in the Requests list; pending refunds are agent-memory only.
  - S2 is accepted. S3 starts only after its preflight is approved.
---

### S3: Governance changes, races and invalidation

**S3 amendments (approved at the S3 preflight).** Design section 4.5.1 records the Rule Applicability algorithm, blocked-cause tracking, configuration-apply semantics, the governance lock-timeout code and the expiry display label.
- **I-01 is one test obligation in two legs.** The agent and category legs are completed in 14.1. The use-case leg is completed in 14.3 through `config/apply`. I-01 stays unchecked until both legs pass.
- **Migration `0004_governance`** adds `suspensions`, `suspension_requests`, `risk_tier_proposals`, `config_versions.document` (with an explicit absence reason for older rows), guards and minimum column-level grants.
- **Race tests use real HTTP endpoints.** Barriers are test-only driver wrappers at COMMIT or at the Nth statement of a governed transaction. No hook was added to `src` unless the preflight's conditions are met.
- **S-01** asserts the real revoke endpoint's terminal outcome and APPROVAL_POLICY_CHANGED.
- **`operator.seed.test.ts`** reuses one connection and batches each table's secret checks, adds `REQUESTER_HANDLE_SECRET`, and has a positive control. No timeout was raised.


- [x] 14. Governance mutation paths
  - [x] 14.1 Suspension, resumption and Suspension Requests
    - **Deliverable:**
      - `withGovernanceTx` endpoints for suspend and resume of an agent or category (Administrator, or a Security Owner within their own use case), each with a reason. Every affected open request, task and approval is invalidated or closed in ascending ID order, in the same transaction. DISPATCHED and RESULT_RECORDED requests are left for the release recheck.
      - Suspension Requests (other owners; shared L1; no enforcement effect).
      - Lifecycle exits through configuration apply.
    - **Dependencies:** S2
    - **Verify:** `npm run test:db -- C-03 C-03a C-03b C-03c C-08 C-10 I-01`
    - **Accept:** C-03, C-03a (governance first), C-03b (execution first), C-03c, C-08, C-10 and I-01 are implemented, using barrier hooks that are active only in `NODE_ENV=test`. Production builds refuse a fault configuration.
    - _Requirements: 1.4, 5.5, 13.14, 13.15, 27.1 to 27.20; Design: §3.2, §4.5_
    - **S3 verification (run):** `I-01.suspension.test.ts` (12: agent and category legs, authorization, Suspension Requests), `C-03.serialization.test.ts` (11: C-03 at every step boundary of the execute path and at the first, last and COMMIT boundaries of the suspension path, C-03a, C-03b, C-03c, C-07 governance halves, C-08, C-10). Every mutation is the real HTTP endpoint; barriers are a test-only driver wrapper (`barrier.ts`); **no hook was added to `src`**. A mutation making governance take a shared lock instead of exclusive is caught by the exclusive-L1 trigger.
    - **I-01 is complete only with 14.3's use-case leg** (`I-01.usecase-leg.test.ts`). Both legs pass.
  - [x] 14.2 Owner reassignment
    - **Deliverable:** atomic replacement, or rejection when a required owner would be removed from an ACTIVE use case; invalidation of tasks and approvals that need the role.
    - **Dependencies:** 14.1
    - **Verify:** `npm run test:db -- I-02 owners`
    - **Accept:** I-02 is implemented; the removal-without-replacement rejection is tested.
    - _Requirements: 6.2, 6.4, 6.8, 12.22, 13.10; Design: §3.2.4, §4.5_
    - **S3 verification (run):** `I-02.owners.test.ts` (7): invalidation, version increment, required-owner rejection, eligibility (R6.3), authorization, one account holding two roles.
  - [x] 14.3 Permission revoke and configuration apply with Rule Applicability
    - **Deliverable:**
      - `config/apply` (Administrator): schema validation, retire-not-delete for assets with audit events, version history, documentation-only edits that don't increment a revision, and per-approval applicability evaluation (exact or `*`).
      - Applicable changes give DENIED with APPROVAL_POLICY_CHANGED; undetermined applicability gives BLOCKED_PENDING_REVIEW with the previous status kept.
      - Permission revoke.
    - **Dependencies:** 14.1
    - **Verify:** `npm run test:db -- C-04 S-01 S-02 S-04`
    - **Accept:** C-04, S-01, S-02 and S-04 are implemented.
    - _Requirements: 1.5, 2.6, 3.4, 3.5, 4.5, 4.6, 5.6, 5.7, 8.8, 8.9, 12.16 to 12.18, 13.6, 13.7, 13.8, 13.12, 13.13, 30.1 to 30.8; Design: §3.2.4, §4.5, §9.1_
    - **S3 verification (run):** `S-01.stale-authorization.test.ts` (11: S-01, S-02, S-04 through `permissions/revoke` and `config/apply`), `config.apply.test.ts` (15: strict schema, expected base version, concurrent submissions, all-or-nothing, retire-not-delete, stored document free of secrets, preview), `C-04.policy-race.test.ts` (rule change, Permission revoke, suspension, owner change, each racing an execute or an approval decision in both orders, and two governance mutations), `packages/core/test/applicability.test.ts` (30, each criterion R30.3 to R30.8 mapped), `governance-doc.test.ts` (6). S-01 now asserts the real revoke endpoint's terminal outcome and APPROVAL_POLICY_CHANGED; the S2 helper-based tests remain as defence in depth.
  - [x] 14.4 Blocked-request review, re-evaluation and expiry sweeper
    - **Deliverable:**
      - Re-evaluate and invalidate actions for blocked requests (Reviewer, Administrator, or own Security Owner), with no manual release control.
      - An expiry sweeper (every 15 s; shared L1; `FOR UPDATE SKIP LOCKED LIMIT 50`) that persists EXPIRED for tasks, approvals and requests, including blocked ones.
    - **Dependencies:** 14.3
    - **Verify:** `npm run test:db -- I-03 sweeper`
    - **Accept:** I-03 is implemented.
    - _Requirements: 12.9, 30.9 to 30.17, 31.13; Design: §3.5, §4.5_
    - **S3 verification (run):** `I-03.blocked-review.test.ts` (15: durable causes, repeated blocking, no clearing by a clean latest change, expiry wins, invalidated approval never revived, infrastructure failure is not an applicability result, role filtering), `sweeper.test.ts` (13: boundaries, BLOCKED expiry, DISPATCHED and RESULT_RECORDED left alone, idempotence, two concurrent sweepers, skipped locked rows processed later, decision and governance races, bounded wait behind governance, audit rollback, schedule continues after errors, stop() waits for an in-flight sweep), `expiry.label.test.ts` (3). The sweeper runs from the production bootstrap only (`index.ts`), every 15 s.
  - [x] 14.5 Risk-tier downgrade proposals
    - **Deliverable:** a `risk_tier_proposals` migration; proposal creation through config apply; the Reviewer decision with digest echo; a recheck of status, expiry, role, proposer ≠ approver, digest and base revision in one exclusive-L1 transaction.
    - **Dependencies:** 14.3
    - **Verify:** `npm run test:db -- G-01`
    - **Accept:** G-01 is implemented.
    - _Requirements: 7.1 to 7.3, 7.6 to 7.9; Design: §4.7_
    - **S3 verification (run):** `G-01.risk-downgrade.test.ts` (8): proposal only, mixed submission rejected whole, proposer cannot approve even holding the Reviewer role, STALE, digest mismatch and tampered record, EXPIRED exact to the millisecond, REJECT.
  - [x] 14.6 Audit-write failure for governance mutations
    - **Deliverable:** every governance path writes its audit event inside T_govern; a failure gives AUDIT_WRITE_FAILED with state unchanged.
    - **Dependencies:** 14.1 to 14.5
    - **Verify:** `npm run test:db -- A-02`
    - **Accept:** A-02 is implemented for every path listed in design §3.2.4.
    - _Requirements: 16.11, 16.12; Design: §3.2.4, §7.2_
    - **S3 verification (run):** `A-02.governance-audit.test.ts` (19): AUDIT_WRITE_FAILED and an unchanged whole-state snapshot for 17 governance paths, then the same call succeeds.

- [x] 15. Governance actions UI (minimal)
  - **Deliverable:** a Governance actions view with:
    - suspend and resume;
    - Suspension Requests;
    - owner reassignment;
    - Permission revoke;
    - configuration apply as a JSON editor with schema validation and a diff preview (no per-type CRUD editors);
    - the risk-downgrade decision;
    - blocked-request review.
  - **Dependencies:** 14.1 to 14.5
  - **Verify:** `npm run test:e2e -- s3-governance` *(planning addition)*: suspend the agent while a refund awaits approval; the request becomes DENIED with AGENT_NOT_ACTIVE; resuming doesn't revive it.
  - **Accept:** each action is reachable by the authorized roles only.
  - _Requirements: 6.1, 27.3, 27.8 to 27.10, 30.9; Design: §9.1_
  - **S3 verification (run):** `e2e/s3-governance.spec.ts` (3 in Chromium): suspend while a refund awaits approval gives DENIED AGENT_NOT_ACTIVE and resume does not revive it; per-role sections with no release control; the configuration editor. Visible controls are never authority: the server decides every request.

- [x] 16. **Checkpoint S3: human review** (accepted with documented limitations and verification exceptions)
  - **Accepted by the reviewer's decision after closeout round 3.** **V-01 Docker Compose startup: NOT RUN / unverified. V-02 remote GitHub Actions: NOT RUN / unverified.** The S2 and S3 limitations recorded below and at checkpoint 13 are retained. **Linked requirement exception EX-1 (legacy seeded integration):** R2.3 and R2.4 are implemented for new application registrations; the seeded row has no recorded version, owner or provenance (not invented), R2.8 is not claimed for it, the S5 inventory must show "Owner not recorded", and it must be resolved (explicit authenticated registration, or a separately approved fixture/bootstrap policy) before the final submission, task 31. It does not block this acceptance.
  - **Latest executed evidence (exact):** full `ci:local` at `6c510c6`: 409 DB tests in 38 files, 19 e2e, 306 unit. `integration-registration.test.ts` at `461a84e`: 22 passed. The `INTEGRATION_RETIRED` correction was verified with the targeted files named in its commit; no new aggregate is claimed.
  - Review: the race and serialization tests C-03, C-03a, C-03b, C-03c, C-04, C-08 and C-10 (and the governance halves of C-07); tests S-01, S-02, S-04, I-01 (both legs), I-02, I-03, A-02 and G-01; the governance UI; no shared-to-exclusive lock upgrade anywhere (lint rule, runtime nesting guard, the C-10 trigger and the race tests; none of them alone proves every lock-order property).
  - **Run results** (final `npm run ci:local`, exit 0, log `.local/logs/ci-s3-final-3.txt`): unit 296 (core 91, agent 81, mcp 13, server 106, web 5); server DB tests **357 passed in 33 files**; e2e **14** (S1 6, S2 5, S3 3) in Chromium against `pgg_e2e`; `check:secrets`, `check:mcp-deps`, `check:test-code` (with self-tests), lint, lint:selftest, typecheck and build passed. Two earlier consecutive full `test:db` runs also passed 357 of 357 (`db-s3-2.txt`, `db-s3-3.txt`).
  - **Failures seen on the way, recorded as observed.** The first full `ci:local` run failed 7 tests in 4 files, all test-isolation problems between files that share one database (an audit query picking another file's event, test accounts left behind, a request list sorted by a past clock, leftover open requests counted by the first sweep); fixed in the tests. Two later full runs each failed one S2 timing test while the machine load average rose above 20 (`K-02` intake with a 4 s delayed COMMIT, `tx.helpers` shared mode with an 80 ms head start); both passed alone and in other full runs. They were changed as described in the implementation notes. **Load is correlated with those failures and is not established as the cause.**
  - **Migration:** `0004_governance` up, down and up verified on a disposable database; least-privilege checks pass; `pgg_dev` was migrated non-destructively (data intact; its one configuration row records `PRE_S3_HASH_ONLY`). `pgg_dev` was not reset.
  - **Not verified, carried over:** V-01 Docker Compose startup and V-02 remote GitHub Actions stay **NOT RUN / unverified**. The workflow file gained the `check:test-code` steps; it has not run remotely.
  - **S3 limitations and open points for your review:** (1) the applicability interpretation for a rule whose scope is narrowed away from a request it governed (design 4.5.1); (2) the governance document excludes accounts, credentials, integrations, fixtures and system state, and refuses removal except for policy rules; (3) a downgrade must be submitted alone and one at a time; (4) the tier has no evaluator effect; (5) blocked requests are visible in the view with no push notification; (6) the sweeper takes one batch of 50 per run and ignores hosted-model states; (7) a SUSPENDED agent moved to RETIRED leaves its suspension row open; (8) the expiry label and every visible control are display only, the server decides; (9) the lint rule is syntactic.
  - **Review round 1 (bounded), checkpoint stays unchecked:**
    - Accepted: old-scope OR new-scope match makes a narrowed-away rule applicable (regression coverage in `applicability.test.ts` and, through the real endpoint, in `S-01.stale-authorization.test.ts`); one standalone downgrade proposal at a time; Governance-only blocked visibility; one expiry batch of 50 per cycle, no hosted-model transitions.
    - Item 1 (removal): `config.removal.test.ts` (16) shows, per entity type, that omission is refused and retirement is an explicit status edit, and that a removed policy rule's Decisions, Approvals, audit events and earlier configuration version survive; the removal event now records the rule's previous record.
    - Item 2 (suspended then retired): `retired-suspension.test.ts` (1) and `e2e/zz-s3-retired.spec.ts` (1). The read model reports such a suspension as superseded history, not open, and the view offers no resume or suspend.
    - Item 4 (S2 timing tests): `K-02` now holds the COMMIT behind a gate and proves from `pg_stat_activity` that a written, open server transaction exists when the response is asserted; `tx.helpers` has no timer.
    - **Closeout round 2 (implemented, verified, checkpoint 16 still unchecked):** R7.2 and R7.3 tier guidance, R7.8 labels in every view that exists today (S5 views still owe it), permanent non-reuse of a removed rule's ID, and R2.3 integration registration (metadata through the application, credentials by the operator only, retirement with closure). Requests closed by an integration's retirement carry the dedicated Reason Code `INTEGRATION_RETIRED` (explicitly approved glossary correction, no numbered criterion added). The operator-seeded integration is the legacy exception **EX-1** (see implementation notes): version, owner and provenance unrecorded and not invented; R2.8 not claimed for it. **Not required in the MVP:** the risk tier affecting the evaluator (R7.4, R7.5 define High-Impact by Tool and operation), notifications for blocked requests (no requirement or design text), account provisioning through the application (R24.10).
    - Results of this round: server DB tests: **374 passed in 35 files** in the full run; after it the updated `S-01` file was run separately (12 passed). No full-suite total after that addition has been executed yet; e2e **15 passed**; the full `ci:local` was not rerun. The unit-test counts above are unchanged.
  - Stop for your approval before S4.

---

### S4: Hosted drafting, unknown outcomes, authorized release and outbox

- [x] 17. Model adapter and fake provider
  - **Deliverable:**
    - `apps/server/src/model/adapter.ts`: plain `fetch`, redirect set to error, an `AbortController` timeout equal to `model_timeout`, no retry wrapper or retrying agent, and an assertion that no governed transaction is active.
    - The classification table from design §6.1.
    - A deterministic fake provider, with scripted responses and a call counter, used by every automated test.
  - **Dependencies:** S1
  - **Verify:** `npm test -w apps/server -- H-01`
  - **Accept:** H-01 is implemented: each scripted outcome maps to its class, with exactly one outbound call per request.
  - _Requirements: 24.4, 32.3 to 32.7; Design: §6.1_

- [x] 18. Reservation, results, unknown outcomes and release
  - [x] 18.1 Dispatch Reservation, T_result and sweeper
    - **Deliverable:**
      - The ALLOW hosted branch of T_intake and the explicit T_reserve: DISPATCHED, dispatch lease and intent audit, with the provider called only after commit.
      - T_result: RESULT_RECORDED with `model_outputs` (output and SHA-256), or FAILED, or OUTCOME_UNKNOWN; draft checks MON-OUTPUT-CHECK (length 20 to 2,000 inclusive; `demo-phrases-v1` literal, case-insensitive, counted once).
      - The `late_results` table.
      - A dispatch sweeper that marks DISPATCHED older than `model_timeout + 15 s` as OUTCOME_UNKNOWN and never redispatches.
    - **Dependencies:** 17, 11.1
    - **Verify:** `npm run test:db -- K-03 K-04 C-09 H-09 H-02.hosted drafts`
    - **Accept:** K-03, K-04, C-09, H-09 and the hosted cases of H-02 are implemented, plus draft-check unit cases for the phrase list.
    - _Requirements: 15.7, 16.7, 17.3, 18.8, 18.24 to 18.26, 18.28, 32.1 to 32.9, 34.12; Design: §6.1, §6.2_
  - [x] 18.2 Distinguish confirmed authorization denial from infrastructure failure in T_release
    - **Deliverable:** a typed release-outcome classifier used by T_release. It has no new request state; it only chooses among existing statuses.

      | Outcome class | Condition | Effect |
      |---|---|---|
      | Confirmed authorization denial | One of the R33.4 Hard Authorization Denial conditions AGENT_NOT_ACTIVE through TOOL_ACCESS_NOT_APPROVED is true against current state. It takes precedence over undetermined applicability. | First release (RESULT_RECORDED): OUTPUT_WITHHELD (terminal) with the primary code. Later release (EXECUTED): withheld for this attempt only; status stays EXECUTED. |
      | Undetermined applicability | No denial is confirmed, but Rule Applicability can't be evaluated safely | Withheld for this attempt only on either path; return POLICY_APPLICABILITY_UNKNOWN; status unchanged (RESULT_RECORDED stays pending release); in a separate best-effort transaction (when the audit store is writable) record an `OUTPUT_RELEASE_REVIEW_NEEDED` audit event with the Finding for the Security Owner and Administrators. No output, no automatic release, no redispatch, no manual bypass. |
      | Infrastructure failure | Any condition in design §3.2.6, an audit-write failure, or a policy-engine exception | Rollback; Response-Only Result; status unchanged; no output; never OUTPUT_WITHHELD |

    - **Dependencies:** 18.1
    - **Verify:** `npm test -w apps/server -- release.classifier` (planning addition)
    - **Accept:** every §3.2.6 error class maps to "infrastructure failure"; only R33.4 hard-denial Findings map to "confirmed denial"; undetermined applicability maps to its own class; a case with both a confirmed denial and undetermined applicability maps to "confirmed denial".
    - _Requirements: 16.5, 16.12, 32.10, 32.13, 32.16, 32.19, 33.4; Design: §3.2.6, §3.7_
  - [x] 18.3 Output Release Request endpoints (T_release)
    - **Deliverable:**
      - `POST /gw/v1/actions/{id}/release`, plus `POST /api/v1/requests/{id}/release` for the Requester's own preview, following design §3.7: full authentication and scope; maintenance check; status gate; fresh recheck; durable Re-evaluation Record and release-attempt audit event before the response; output read inside the transaction and returned only after commit.
      - Repeatable release of the same stored bytes, with no retrieval counter.
      - `Cache-Control: no-store` and `Pragma: no-cache`.
      - "output returned in response" wording, with no client-receipt claim.
      - No import path to the model adapter.
      - The asymmetry (behavior 2) documented in `docs/DEMO.md` and in the limitations text.
    - **Dependencies:** 18.2
    - **Verify:** `npm run test:db -- H-05 H-06 H-08 H-11 H-12 H-13 H-14 S-03`
    - **Accept:** H-05, H-06, H-08, S-03 and the design tests H-11 to H-14 are implemented:
      - **H-11:** a confirmed denial on the *first* release makes it OUTPUT_WITHHELD; a later resume and retrieval still return no output.
      - **H-12:** after a successful first release, revocation withholds one retrieval and the status stays EXECUTED; once authorization is restored, retrieval returns the same bytes.
      - **H-13:** an injected lock timeout, deadlock, audit-insert failure or policy-engine exception during the *first* release returns a Response-Only Result, leaves the status RESULT_RECORDED, and a later authorized release succeeds.
      - **H-14:** undetermined applicability returns POLICY_APPLICABILITY_UNKNOWN, withholds only that attempt, keeps RESULT_RECORDED, records and routes the finding, and a later complete recheck can release the output. No provider call occurs.
    - _Requirements: 25.4, 29.10, 29.21, 32.10 to 32.19, 33.4; Design: §3.7, §6.3, §12.3_

- [x] 19. Drafting and outbox scenarios
  - [x] 19.1 Agent drafting flow and draft preview
    - **Deliverable:** the agent "draft reply" intent through a hosted operation; the UI draft preview with the label "AI-generated draft. Requires human review before sending."; status labels `in_flight`, `completed_pending_release`, `released`, `failed`, `outcome_unknown` and `withheld`.
    - **Dependencies:** 18.3
    - **Verify:** `npm run test:e2e -- s4-draft` *(planning addition, fake provider)*
    - **Accept:** R23.6 works; the label appears only on customer-facing previews.
    - _Requirements: 18.22, 18.23, 23.6; Design: §6.2, §9.1_
  - [x] 19.2 Secondary outbox publication
    - **Deliverable:** the "publish draft" intent: REQUIRE_APPROVAL, then approval, then `/execute`, which writes one `customer_messages_demo` row (synthetic, not delivered) with no network call. Plus an outbox view.
    - **Dependencies:** 19.1, 11.1
    - **Verify:** `npm run test:e2e -- s4-outbox` *(planning addition)*; a network-call spy asserts there is no outbound request.
    - **Accept:** the R28 flow works.
    - _Requirements: 24.4, 28.1 to 28.6; Design: §9.3_

- [ ] 20. Optional live-model demonstration (manual, not in CI) **(excluded from checkpoint 21; not implemented; no external call authorized)**
  - **Deliverable:** `npm run demo:live`, which uses `MODEL_BASE_URL`, `MODEL_NAME` and `MODEL_API_KEY` from `.env` and records latency and outcome class to a local file outside the repository. It is documented as non-deterministic and not part of pass or fail.
  - **Dependencies:** 19.1
  - **Verify:** manual run only; excluded from `npm test` and CI by configuration.
  - **Accept:** CI configuration shows no live-provider step.
  - _Requirements: 32.5; Design: §10.3_

- [x] 21. **Checkpoint S4: human review** (accepted with documented evidence limitations and carried-forward exceptions)
  - **Status: accepted by the reviewer's decision.** This is not a claim that every S4 acceptance condition was independently verified or that later commits pass the full suite.
  - **Evidence limitations accepted:** the 365 unit, 472 DB (48 files, one `vitest run -c vitest.db.config.ts` invocation, not a sum of file-by-file runs) and 21 e2e results come from one `ci:local` run (`.local/logs/ci-s4-final.txt`) on the tree committed unchanged as `cf98111`, `28908a8` and `d9bf968` (only `tasks.md` and `docs/implementation-notes.md` were edited after the run). It is the first fully green run in the S4 series and was not repeated. File-by-file terminal output, per-file S4 counts and the six S4 mutation checks have no retained log. Load-related timeouts in `rule-id-reserve`, `config.removal`, `operator.seed` and `check-mcp-deps` are known flakes, not fixed. See the retained-baseline section in `docs/implementation-notes.md`. From here the targeted, change-based verification policy applies; the complete regression stays a final-candidate gate.
  - **Carried forward, open:** **V-01** Docker Compose startup NOT RUN / unverified. **V-02** remote GitHub Actions NOT RUN / unverified (the push of `e933c0e` to `origin/main` does not verify the workflow). **EX-1** (legacy seeded integration, "Owner not recorded") **blocks the final submission** unless separately resolved. The **R7.8 labels** on the S5 views are outstanding. Task 20 is optional, not implemented and excluded. `pgg_dev` is still at migration 0004; 0005 and 0006 and the seed additions are reported commands awaiting separate approval.
  - **Run results** (final `npm run ci:local`, exit 0, log `.local/logs/ci-s4-final.txt`): unit 365 (core 109, agent 88, mcp 13, server 139, web 16); server DB tests **472 passed in 48 files**; e2e **21** (S1 6, S2 5, S3 6, S4 2, plus the final retired-agent spec) in Chromium against `pgg_e2e`; every static check, lint, typecheck and build passed. Failures seen on the way (load-related timeouts, a UUID-contains-"1250" test flake, spec ordering) are recorded in the S4 section of `docs/implementation-notes.md`. **Not verified, carried over:** V-01 Docker Compose startup and V-02 remote GitHub Actions stay NOT RUN / unverified. **Carried:** EX-1 (blocks final submission) and the S5 R7.8 labels. Task 20 is optional, not implemented, and excluded from this checkpoint.
  - **S4 amendments (approved at the S4 preflight):** see design "S4 amendments". Proposed tests added to the map, approved: **K-05** (provider responds, crash before the result is recorded; 18.1), **H-15** (reservation race: parallel same-key intakes and parallel `/execute`, one reservation and one provider call; 18.1), **H-16** (concurrent first release: serialized transition, per-attempt evidence, audit-failure and denial races; 18.3), **H-17** (uncertain reservation COMMIT on intake and `/execute` never dispatches; 18.1), and **reservation audit-failure coverage** (A-01 hosted: no reservation, no provider call; 18.1). Checkpoint 21 depends on 19.2 only; task 20 is optional.
  - Review: the drafting, release and outbox flows; tests H-01, H-05, H-06, H-08, H-09, H-11 to H-14, K-03, K-04, C-09 and S-03 implemented.
  - Stop for your approval before S5.

---

### S5: Monitoring, read-only MCP, views, accessibility
**S5 authorization and amendments (approved at the S5 preflight; recorded before implementation; see design "S5 amendments").** Tasks 22 to 25 and checkpoint 26 are authorized. Verification is targeted and change-based; no full suite is run before the final-candidate gate. Narrow decisions: D1 six MCP tool names; D2 "Recorded policy denials"; D3 simulation costs (1.00 per model invocation, 1.00 per local tool invocation, priced at the configuration version in effect, hosted tool not double counted); D4 Administrator monitoring-config route and form; D5 deterministic alert owner roles from the affected use case, R27.8 moved into 22.2; D6 object-level read authorization shared by the UI and the MCP read API; D7 restart-safe overlapping ingestion, windows evaluated from source tables, "not evaluated" instead of zero; D8 phrase list read inside T_result; D9 heading-only themed labels and accessibility fixes; D10 dependencies. Migrations 0007 and 0008 are for disposable and test databases only; `pgg_dev` is not touched. **EX-1 still blocks the final submission.**

- [x] 22. Monitoring
  - [x] 22.1 Monitor worker and alerts
    - **Deliverable:**
      - Migrations for `alerts` (partial unique open-alert index), `alert_evidence`, `monitor_processed`, `monitoring_config_versions` and `phrase_lists` (versioned).
      - A monitor loop (every 5 s, 5-minute window, processed-event table, no `seq` cursor) evaluating the eight checks on Findings and check IDs, with demo-default labels, config version, threshold and observed value.
      - "Not evaluated" status when inputs are unavailable.
      - (S5 amendment) `usage_facts` (priced invocation-start facts), `monitor_state` and `monitor_check_status`; the phrase list and draft length bounds are read inside T_result and stored with `draft_checks`.
      - No governance writes.
    - **Dependencies:** S4
    - **Verify:** `npm run test:db -- M-01 M-02`
    - **Accept:** M-01 (all boundary cases) and M-02 are implemented, including R23.15 (the third HR denial raises MON-REPEATED-DENIAL).
    - **S5 result (targeted, see checkpoint 26):** migration `0007_monitoring` (alerts, alert_evidence, monitor_processed with a composite key, monitoring_config_versions, phrase_lists, usage_facts, monitor_state, monitor_check_status, and the NOLOGIN `pgg_view` role); `apps/server/src/monitor/` (worker, settings, config edit, alert status); the phrase list and draft length bounds are read inside T_result and stored with `draft_checks` (D8). Tests: `M-01.monitoring` (10), `M-02.ordering` (7), `M-03.config-and-alerts` (15), `M-04.drafts-and-usage` (10), core `monitoring.test` (17). The monitor runs every 5 s, starts without any callback, and is stopped on shutdown (`bootstrap.test`).
    - _Requirements: 18.1 to 18.21, 18.27, 23.15; Design: §7.4_
  - [x] 22.2 Monitoring and alerts UI
    - **Deliverable:** (S5 amendment: also the Administrator monitoring-configuration form and route, and R27.8, the recommendation with suspend and Suspension Request controls that call the existing S3 paths) a Monitoring view with check definitions, inputs, thresholds, windows and limitations; the "synthetic estimate" cost label; heuristic phrase-check wording with false-positive text; alert status changes (Reviewer or Administrator); and the empty-state wording.
    - **Dependencies:** 22.1
    - **Verify:** `npm run test:e2e -- s5-monitoring` *(planning addition)*
    - **Accept:** each label and statement from R18 is visible.
    - **S5 result:** `Monitoring.tsx` ("Watchtower"), `POST /api/v1/alerts/:id/status` (Reviewer or Administrator), `POST /api/v1/monitoring/config` (Administrator, exclusive L1, versioned, audited), and R27.8: the recommendation shows a suspend control (Administrator, Security Owner) or a Suspension Request control (Business, Data, Legal Owner) that calls the existing S3 paths; a Reviewer or Auditor sees the Alert and no control. `e2e/s5-monitoring.spec.ts` (1 test, 7 behaviors) passed.
    - _Requirements: 18.12, 18.13, 18.16 to 18.21, 18.26; Design: §9.1_

- [x] 23. Read-only MCP interface
  - **Deliverable:**
    - The read API (`/api/v1/read/*`, GET only), authorized per call against the token's scopes and the account's current roles, with redacted DTOs.
    - `mcp_tokens` migration and `operator mcp-token issue|revoke|list` (raw token printed once; hash stored; default 7-day and maximum 30-day expiry).
    - `apps/mcp` stdio server with the six tools, depending only on the MCP SDK and `fetch`.
  - **Dependencies:** S4
  - **Verify:** `npm run test:db -- T-01 O-03`; `node scripts/check-mcp-deps.mjs`
  - **Accept:** T-01 and O-03 are implemented. O-03 checks that the route table has no reset, maintenance or audit-mutation routes, and that MCP is GET-only.
  - **S5 result:** migration `0008_mcp_tokens`; `operator mcp-token issue|revoke|list` (the token is on stdout once and alone); `GET /api/v1/read/*` with six routes behind six scopes, authenticated per call (unexpired, unrevoked, active account, scope) and authorized against current roles and object-level visibility; `apps/mcp` with exactly the six approved tools, an HTTP-only client that talks to one configured origin and refuses redirects. Dependencies added: `@modelcontextprotocol/sdk` 1.32.2 and `zod` (its peer) in `apps/mcp`; `@axe-core/playwright` 4.14.0 (dev). Tests: `T-01.mcp-tokens` (10), `T-02.operator-cli` (2), `O-03.route-table` (6), `V-02.visibility` (the test; 6, and 9 after the S5 repair; not the V-02 exception), `V-03.output-surfaces` (4), `apps/mcp/src/mcp.test` (13), `check:mcp-deps` passes.
  - _Requirements: 11.11, 16.1, 17.1, 17.2, 22.1 to 22.4, 29.5; Design: §2.6, §8.2_

- [x] 24. Inventory, scope and limitations views
  - **Deliverable:** a dashboard with the Recorded Inventory (unlinked flag), owners, pending approvals, recent decisions and audit search; agent detail and scope views; risk tiers labeled as internal classification; a Limitations view with every R25.4 statement, including both intentional behaviors above and "delivered information can't be recalled".
  - **Dependencies:** S4, 22.1
  - **Verify:** `npm run test:e2e -- s5-views` *(planning addition)*
  - **Accept:** each R20.1, R1.7, R2.10, R2.11 and R25.4 item is present.
  - **Carried exception EX-1:** if the legacy seeded integration still exists, the inventory shows "Owner not recorded" and "Version not recorded" for it, never an invented value.
  - **S5 result:** `Views.tsx` (Dashboard, Agent detail "Coven registry" with "Circle of reach", use case, dataset and tool detail, audit search, Limitations), `apps/server/src/views/` (one visibility definition for every list, count, total and single read). The remaining R7.8 labels are shown in every new view and read DTO. EX-1 is shown honestly ("Owner not recorded", "Version not recorded", plus a data-derived Limitations notice); **EX-1 is still open and blocks the final submission.** `e2e/s5-views.spec.ts` (3 tests) passed.
  - _Requirements: 1.7, 2.7, 2.9 to 2.11, 3.6, 4.7, 5.8, 6.5, 7.8, 7.9, 8.11, 11.13, 20.1, 23.4, 24.9, 25.1 to 25.5; Design: §9.1_

- [x] 25. Accessibility and restrained Halloween presentation
  - **Deliverable:**
    - Design tokens (dark default; AA contrast); themed labels always paired with the plain term; text labels on every status and severity.
    - Keyboard paths for the four core workflows, with visible focus.
    - Reduced motion; no sound, gore or game mechanics.
  - **Dependencies:** 24
  - **Verify:** `npm run test:e2e -- U-01` (Playwright with axe-core, keyboard-only runs of the R23 and R28 flows on the fake provider)
  - **Accept:** U-01 is implemented.
  - **S5 result:** control boundaries now meet 3:1 (they were 1.4:1 to 1.6:1; axe does not check this, so `apps/web/src/a11y.test.ts` checks the tokens), focus is visible on every control type, a skip link, focus moves to the page heading on every route change, reduced motion, heading-only themed labels paired with the plain term. `e2e/U-01.a11y.spec.ts`: axe-core (WCAG 2.2 A and AA tags) over every view as three kinds of user, and four keyboard-only runs (viewing an Agent; the refund journey with the approver's decision and the evidence export; the outbox journey; the audit, monitoring and select/textarea forms). **The manual keyboard, screen-reader and theme-restraint reviews were not done by a person; an agent-driven keyboard session was run later (see the implementation notes) and found one failure.**
  - _Requirements: 20.5, 21.1 to 21.7; Design: §9.4_

- [x] 26. **Checkpoint S5: human review**
  - **Status: ACCEPTED by the reviewer, with the documented evidence limitations.** S5 (tasks 22 to 25) was implemented and verified by TARGETED, change-based tests. No full suite, `ci:local`, all-DB or all-e2e run was made for S5 (policy of the S4 review). The last full run is the S4 baseline (`ci-s4-final`, `d9bf968`), carried forward unchanged and not repeated; the complete regression is the final-candidate gate.
  - **S5 repair (after the acceptance-gap review): implemented, verified by targeted tests and accepted.** One durable, priced invocation start per execution attempt (migration `0009_usage_starts`, T_start, in-transaction pricing for hosted reservations, monitor copies starts, attempt rows only as a fallback), the three visibility tests, and the documentation corrections. The counting rules were then pinned (hosted revalidation failures are not facts; see `docs/implementation-notes.md`, "S5 repair"). **The manual accessibility session was agent-driven, keyboard-only Chromium; it was NOT a human screen-reader or visual review.** one item FAILED ("Skip to main content" was not the first Tab stop after a fresh load: the page moved focus to its heading). It was corrected with the approved smallest change (`App.tsx` previous-route-key ref, a `U-01` assertion; the sign-in page is NOT APPLICABLE by design) and rechecked on the same pages: 15 of 15 pass. **The skip link on the sign-in page is NOT APPLICABLE** (one form, no header or navigation to bypass). See `docs/implementation-notes.md`, "Recheck after the correction".
  - **Targeted results, the commands, retained versus session-only evidence, what was not rerun, the migration and dependency review, and the manual checks:** see `docs/implementation-notes.md`, "S5" and "S5 repair".
  - **Carried forward, open (accepted as such):** **EX-1** blocks the final submission. **V-01** (Docker Compose startup) and **V-02 (the exception: the remote GitHub Actions run)** stay NOT RUN (not to be confused with **V-02.visibility, the S5 test file**). **Manual accessibility, NOT RUN:** a screen reader, zoom and reflow, the reduced-motion toggle, a second browser, and a person's own manual pass. **Task 20** is not implemented. **Alert notifications** are not built (an Alert is shown, never sent). The **landing-page dashboard** is not built (the Demo console is still the landing page). **Third-party notices** are outstanding (task 30: the MCP SDK tree under MIT, ISC and BSD, and axe-core and `@axe-core/playwright` under MPL-2.0 for development tooling). The **S2 to S5 evidence limitations** stand (retained logs, session-only evidence and tests not rerun are listed in `docs/implementation-notes.md`; the last full run is the S4 baseline `ci-s4-final`). **`pgg_dev` remains at migration 0004; migrations 0005 to 0009 and the seed are NOT applied to it** (the command `npm run db:migrate` is reported, pending separate approval). **The final-candidate full regression gate is preserved** (unit, DB, e2e, build, lint, typecheck, secret, dependency-boundary and test-artifact verification on the final candidate).
  - Review: monitoring, MCP and views; tests M-01, M-02, T-01, O-03 and U-01 implemented; manual check of the Halloween theme for restraint.
  - Stop for your approval before S6 (S6 is not started and needs its own authorization).

---

### S6: Operations, reset, performance and submission documentation

**S6 authorization and amendments (approved at the S6 preflight; recorded before implementation; see design "S6 amendments").** Order: migration 0010 with narrow grants; the admission function and heartbeat writer; maintenance behavior and banner; mapping-failure tests; the reset and maintenance CLI; the performance harness; the Dockerfile, `.dockerignore` and runbook; submission documents and `docs:check`; a small maintenance-banner browser test. **H-07 is implemented in 27.2** (27.1 tests admission and heartbeats with a library-level transition). Stop for separate approval before any destructive teardown outside the disposable `pgg_reset_check` database, a Docker build or run (task 29 stays statically verified and NOT RUN), any `pgg_dev` change, provider call, push, publishing, provisioning or `LICENSE`. Checkpoint 31 is the stop. EX-1 still blocks the final submission.

- [x] 27. Maintenance, Quiescence and operator-controlled reset
  - [x] 27.1 Admission control and process heartbeats
    - **Deliverable:**
      - `process_heartbeats` (every 5 s), with a refusal to start a second live server unless in MAINTENANCE.
      - The MAINTENANCE posture on startup: read-only views, a banner, sweepers only until Quiescence, and the monitor and output release off.
      - The R29.22 allowed-operation list enforced in one admission function.
    - **Dependencies:** S5
    - **Verify:** `npm run test:db -- admission` (planning addition); `npm run test:db -- H-07`
    - **Accept:** H-07 is implemented: release during maintenance gives ENVIRONMENT_RESET_IN_PROGRESS with no output, and nothing is released after exit until an explicit call.
  - **S6 result:** migration `0010_operations` (`process_heartbeats`, narrow READ-only operator grants, `system_state` update narrowed to mode, reset phase and entered-by); one `admission(mode, operation)` function in `@pgg/core` that every call site uses; the server heartbeat (5 s, 20 s TTL) with a startup refusal for a second live server outside MAINTENANCE; the `maintenance` flag in the session body and a non-focusable status banner before the skip link. `admission` (13), `heartbeat` (7), the core admission unit test (4), `migrations.updown` 0010 and the bootstrap unit test pass. **H-07 was implemented in 27.2** (`H-07.release-maintenance.test.ts`, 1 test, passes).
    - _Requirements: 29.10, 29.18, 29.21, 29.22; Design: §8.1, §8.6, §8.7_
  - [x] 27.2 Reset CLI phases
    - **Deliverable:** `operator reset start|status|drain|export|skip-export|teardown|abort`, `maintenance inspect|exit` and Ctrl-C handling.
      - `reset start` takes exclusive L1, enters maintenance and writes its audit event in one transaction. If the event can't be written, the reset doesn't start.
      - `drain` confirms Quiescence (stopped processes, no live lease, no in-timeout dispatch), with a configurable drain timeout (default 90 s). A timeout aborts the reset and the System stays in MAINTENANCE.
      - `export` writes redacted, versioned JSON to an operator path, refusing paths in the repository or web root, with unknown outcomes marked. A failed export aborts unless the operator skips.
      - `teardown` re-verifies Quiescence immediately before dropping, recreates the database, re-seeds, and sets a new generation and digest key.
      - Every phase is audited with `PGG_OPERATOR_ID`. No HTTP route exists for any of this.
    - **Dependencies:** 27.1
    - **Verify:** `npm run test:db -- O-01 O-02 P-06`
    - **Accept:** O-01, O-02 and P-06 are implemented.
  - **S6 result:** `apps/server/src/reset/` (guards, Quiescence, export, phase commands, teardown, command line) and `operator reset start|status|drain|export|skip-export|teardown|abort`, `operator maintenance inspect|exit`. Teardown uses the owner credential, drops and recreates the `pgg` SCHEMA under exclusive L1 after re-verifying Quiescence in that transaction, re-seeds with a new generation UUID (`dk-1` unchanged) and writes `ENVIRONMENT_RESET_COMPLETED` as the first audit event. Allow-list: built-in `pgg_reset_check`, extendable only by `PGG_RESET_ALLOWED_DATABASES`; `pgg_dev`, `pgg_test`, `pgg_e2e`, `postgres`, `template0`, `template1` are never targets; `--confirm-database` is required. Tests (all on the disposable `pgg_reset_check`): O-01 (8), O-02 export (5), O-02 command line as real processes (3), P-06 (7), H-07 (1), the guards unit test (9). **Deviations (approved by the owner at the checkpoint 31 preparation: maintenance CLI permissions, stale leases, the redacted export, the stopped expiry sweeper, P-06 and EX-1):** the command line marks no request OUTCOME_UNKNOWN (the operator role is read-only on requests, attempts and leases; a stale lease is cleared by a server restarted in MAINTENANCE), the export is a redacted `reset-export/1` summary and not evidence bundles, only the server writes heartbeats, the expiry sweeper stays stopped in MAINTENANCE (a deliberate safety choice, not a requirement conflict: R29.22 permits it, it does not require it), and P-06's old requester reference is *unknown* after teardown (401 on lookup, INCOMPLETE on intake) rather than a generation mismatch, because the database that stored it is gone; the generation mismatch applies to the generation carried in a request body.
    - _Requirements: 29.1 to 29.26, 34.18, 34.19; Design: §8.2 to §8.6_
  - [x] 27.3 Mapping-storage failure
    - **Deliverable:** fault injection for idempotency-mapping storage that is unavailable or uncertain at intake.
    - **Dependencies:** 6.2
    - **Verify:** `npm run test:db -- A-03`
    - **Accept:** A-03 is implemented: a response-only rejection with no request and no effect.
  - **S6 result:** `A-03.mapping-failure.test.ts` (6 tests, written first and red against the old behavior: 500, 504 or `transient_failure`; then green). A statement failure at the mapping step (insert or the conflict lookup) is a Response-Only 503 `mapping_storage_unavailable` with `Retry-After`, no request, no mapping, no decision, and a best-effort audit event naming no request. A failure in the COMMIT phase is unchanged (reconciled by the durable attempt row; a lost commit resolves to the one request that committed, status only). Intake regressions (A-01/C-02, K-01, K-02, M-05, C-01) pass.
    - _Requirements: 34.13; Design: §5.4_

- [x] 28. Performance measurement harness
  - **Deliverable:** `npm run perf`, running autocannon against the documented workload (5 synthetic agents, 10 requests per second for 60 s, fake provider), plus Playwright tracing for dashboard and timeline load. Results go to `docs/EVALUATION.md` as measured numbers, with the host size stated; targets are listed separately and labeled as targets.
  - **Dependencies:** S5
  - **Verify:** `npm run perf -- --dry-run` validates the configuration. The real run is manual.
  - **Accept:** `EVALUATION.md` contains no number that wasn't measured.
  - **S6 result: the harness is built; the real run is NOT RUN (manual, by decision).** `scripts/perf.ts` and `perf-lib.ts` (a dependency-free, open-loop load generator in place of autocannon, to add no dependency; approved on the condition that it demonstrably measures p50, p95 and p99 under the specified load, which `perf-fidelity.test.ts` shows against a stub with known response times, 6 s in the suite and the full 5 agents, 10 requests a second, 60 s once, both passing), server step timings behind `PGG_TIMING_LOG` (names and durations only, no route), a dedicated disposable `pgg_perf` database that `.env`'s `PGG_DB_NAME` can never redirect, optional Playwright page loads with a trace. Automated: `npm run perf -- --dry-run` (unit test as a real process, with the cluster port closed to prove it connects to nothing), the arithmetic and request bodies (12 unit tests), and the generator and timing file against a real Gateway for two seconds on a disposable database (`perf.load.test.ts`, 2 tests; not a measurement). `docs/EVALUATION.md` carries targets labelled as targets and no measured number, and `docs:check` fails if it says NOT RUN beside a number with a unit.
  - _Requirements: 26.1 to 26.4; Design: §10.4_

- [x] 29. Container image and deployment runbook (no provisioning)
  - **Deliverable:**
    - A `Dockerfile` (one image; `server` and `agent` entrypoints; non-root user; no secrets baked in).
    - `docs/DEPLOY.md`, describing the single-host deployment, host secret store, HTTPS requirement and operator shell access.
    - Nothing is provisioned. Any provisioning needs your explicit approval.
  - **Dependencies:** 27.2
  - **Verify:** `docker build .` locally; `npm run check:secrets` over the image context
  - **Accept:** the image builds and starts against local PostgreSQL in `NODE_ENV=production` only when HTTPS settings are present; otherwise it refuses to start.
  - **S6 result: STATICALLY VERIFIED ONLY. No Docker build or run was made.** `Dockerfile` (one image; default command the server, agent and operator command line by argument; numeric non-root user; pinned `tsx` equal to the lock file; no ENV or ARG that names a credential), `.dockerignore`, `docs/DEPLOY.md` (secrets per process, HTTPS, operator access, what is not covered, the checks to run once Docker exists). `dockerfile.test.ts` (10 tests) reads both files and the tracked file list. The production refusal without HTTPS is the existing `loadConfig` rule, unit tested earlier, and was not exercised through the image. V-01 stays NOT RUN and now covers the image too.
  - _Requirements: 9.9, 17.4; Design: §1.1, §8.7_

- [x] 30. Submission documentation
  - **Deliverable:**
    - Full `README.md`: overview, setup, demo script, limitations, both intentional behaviors, how Kiro was used.
    - `docs/RESET.md` (runbook including downtime and safe evidence handling) and `docs/DEMO.md` (primary refund flow, secondary outbox flow, release asymmetry).
    - `docs/DEMO_DATA.md` (synthetic data statement), `docs/ORIGINALITY.md` (with the novelty statement) and `docs/THIRD_PARTY_NOTICES.md` (generated from the dependency licenses).
    - `LICENSE`. This requires your choice of license; see Decision D-LIC.
  - **Dependencies:** 27 to 29
  - **Verify:** `npm run docs:check` *(planning addition)* checks that the required files exist, the novelty statement is verbatim, the limitations list matches R25.4, and no "tamper-proof", "compliant" or "exactly-once" claims appear.
  - **Accept:** a reviewer can run the full demo from the README on a clean clone.
  - **S6 result:** README (status, demo script, the Limitations repeated word for word from the in-app list, the intentional behaviors, reset, deployment, performance, how Kiro was used, originality, license), `docs/DEMO.md` (full script), `docs/RESET.md`, `docs/DEMO_DATA.md`, `docs/THIRD_PARTY_NOTICES.md` (generated from `package-lock.json`, runtime and development sections, with, for each package, its version, SPDX license, copyright holder, license text and upstream pointer from `scripts/notices-data.json`; `docs:check` fails if the data and the lock file disagree), `docs/ORIGINALITY.md` (kept). `npm run docs:check` (selftest, and 16 unit tests on fixture trees plus the repository's own documents) is in `ci.yml` and `ci-local.sh`; `--final` still fails because **no `LICENSE` exists: decision D-LIC is open, and none was created.** The "a reviewer can run the demo on a clean clone" claim was **not** exercised on a clean clone in S6.
  - _Requirements: 16.9, 16.10, 24.1, 25.1 to 25.5, 29.14, 29.25, 31.18; Design: §6.3, §8.5; implementation-notes §10_

- [x] 31. **Final checkpoint S6: human review**
  - **Blocking exception EX-1:** the legacy seeded integration must be resolved (explicit authenticated registration, or a separately approved fixture/bootstrap policy) before submission. Complete requirements compliance must not be claimed while it stands.
  - **Final-candidate local regression gate: PASSED once, cleanly, on commit `18e2a35`** (after two failed attempts whose causes were test defects, corrected test-only; see `docs/implementation-notes.md`, "Final-candidate local release gate"). One `npm run ci:local` ran every step: the secret, dependency-boundary, test-code and docs checks with their selftests, the performance dry run, lint, typecheck, unit tests in five workspaces, 68 DB test files (625 tests), the build, and 34 browser tests. **This does not close** V-01 (Docker), V-02 (the remote workflow, unverified), the real performance run, a clean-clone README demo, a person's accessibility pass, or D-LIC (no `LICENSE`; `docs:check --final` still fails by design). The "gate has not been authorized or run" wording in the acceptance text below was written before it and is kept as it was.
  - **Push of the final candidate (one-time authorization, now spent):** six commits, `d92bf36` through `8ba695e`, were pushed to `origin/main` as a normal fast-forward, `56876f3..8ba695e main -> main`. The new `origin/main` is `8ba695e20457d626034dcedafccb110db87cdcae`. The pre-push checks passed: remote `main` was `56876f3`, the branch was `main`, the tree was clean, the secret check passed, and no artifacts were tracked. The push may have started a remote workflow, but **no workflow result has been inspected, so V-02 remains unverified** until an actual remote workflow result is reviewed. Every later push needs a fresh explicit approval.
  - **V-02 recorded as passed on the corrected revision.** The `ci` workflow, triggered by a push to `main`, ran at commit `6de50a1498cef9a0187f033740f69821a9632b51`: run https://github.com/Murugarajr/purposegovgate/actions/runs/44544021731, status completed, conclusion success, jobs `test` and `e2e` both completed with success (as reported by the repository owner; the result was not fetched by the agent). The earlier run 43838227476 on `8ba695e` **failed in `e2e`**; that result is kept and is not replaced. The successful run verifies the corrected revision `6de50a1`. It does not establish the cause of the earlier keyboard focus failure (the focus race was only a hypothesis). It is a remote CI result and stays distinct from the local gate result on `18e2a35`. **Only V-02 is closed.** V-01 (Docker), the real performance run, the clean-clone demo, the accessibility pass, D-LIC (no `LICENSE`; `docs:check --final` still fails by design), and the pending `pgg_dev` migrations 0005 to 0010 and seed stay open. Earlier lines in this file that say V-02 was NOT RUN were true when written and are kept as history.
  - **V-01 recorded as passed on commit `48d5022`, with a documented isolation override.** One execution, approved by the owner: check A (the README application steps on the host, PostgreSQL from Compose) and check B (the deployment image against a fresh, separate disposable volume) both passed; both used the throwaway database `pgg_docker_check` on `127.0.0.1:55442` through a temporary Compose override outside the repository, because the repository compose file hardcodes `pgg_dev`. The verbatim `docker compose up -d db` was not run and the compose file was not changed. **Only V-01 is closed. Task 2.1 stays unchecked** (`db.roles` and the permission probes were not run). V-02 stays closed on `6de50a1`. The real performance run, the clean-clone demo, the accessibility pass, D-LIC (no `LICENSE`; `docs:check --final` still fails by design), and the `pgg_dev` migrations 0005 to 0010 and seed stay open. Earlier lines in this file that say V-01 was NOT RUN were true when written and are kept as history. Follow-ups are in `docs/implementation-notes.md`, "V-01: Docker verification".
  - **EX-1 update (after the acceptance below; resolved in the seed, see `docs/implementation-notes.md`, "EX-1 resolution"):** with the owner's approval of option (b) the seed now registers its one integration ("Support & Refund Demo Integration", vendor "PurposeGovGate Demo", version `1.0.0-demo`, owner `demo-business-owner`, ACTIVE, description "Seeded demonstration integration for the support and refund agent in the PurposeGovGate demo environment.") with complete metadata, labelled as demonstration data, and the seed schema now requires vendor, version and owner for every seeded integration. R2.7 is met for it; R2.8 is met only under the approved demonstration-fixture policy (no authenticated person registered it, `registered_by` stays empty). `pgg_dev` was not touched and still holds the old row. **The acceptance text below was written before this change and is kept as it was.**
  - **Status: ACCEPTED by the reviewer. S6 (tasks 27 to 30) is accepted with the documented evidence limitations** (targeted, change-based tests only; no full suite, `ci:local`, all-DB or all-e2e run; the S2 to S5 limitations stand). Accepted, specifically:
    - **Performance harness:** accepted as a measurement harness. **The real performance run was not performed, so no production performance claim is made**; `docs/EVALUATION.md` holds targets labelled as targets and no measured number.
    - **`docs/THIRD_PARTY_NOTICES.md`:** accepted with its documented holder fallbacks (author, contributor or maintainer from package.json, or "not stated"), its pointer-only entries (56 optional platform builds, two aggregate license files, NOTICE files of development tools), and its separate runtime and development sections.
    - **Reset export:** a redacted summary (`reset-export/1`); it does not read model outputs, credentials, tokens or raw parameters (`reset-reads.test.ts`, `db.roles`, O-02).
    - **Expiry sweeper:** it remains stopped during MAINTENANCE, as a deliberate safety choice (R29.22 permits it, it does not require it).
    - **P-06 semantics, as approved:** after teardown an old requester reference is unknown (a lookup is a 401, an intake is recorded incomplete); `ENVIRONMENT_GENERATION_MISMATCH` applies to a generation supplied in a request body. **The six approved maintenance and CLI deviations are recorded** (`docs/implementation-notes.md`, "S6" and "Checkpoint 31 preparation"): the CLI permissions in MAINTENANCE, stale leases cleared by a server restarted in MAINTENANCE, the redacted export, the stopped expiry sweeper, P-06, and EX-1 unresolved by teardown.
    - **EX-1 remains a final-submission blocker and is not resolved by a reset** (teardown re-seeds the legacy integration).
  - **Still NOT RUN:** the real performance run; the Docker build and run (**V-01 now covers the image as well as Docker Compose and remains NOT RUN**); the remote GitHub Actions run (**V-02 remains the unverified remote-workflow exception**, not V-02.visibility, the S5 test file); a clean-clone run of the README demo; a person's accessibility pass; a reset of any database other than the disposable `pgg_reset_check`.
  - **State preserved:** `pgg_dev` remains at migration 0004; migrations 0005 to 0010 and the seed remain pending separate approval. **The final-candidate full regression gate remains preserved** (unit, DB, e2e, build, lint, typecheck, secret, dependency-boundary and test-artifact verification on the final candidate), and it has not been authorized or run. **No `LICENSE` exists, and `npm run docs:check -- --final` fails by design until decision D-LIC is separately decided.**
  - *Earlier status line, kept for the record:* S6 (tasks 27 to 30) was implemented and verified by TARGETED tests; the checkpoint was then open for review.
  - **Not run, stated plainly:** the performance run (manual; `docs/EVALUATION.md` has no measured number), the Docker build and run (task 29 is statically verified; V-01 now also covers the image), the remote GitHub Actions run (V-02, the exception), `ci:local`, the all-DB suite and the all-e2e suite (the final-candidate gate is preserved), a clean-clone run of the README demo, a reset of any database other than the disposable `pgg_reset_check`, and the manual accessibility checks of checkpoint 26. **`LICENSE` was not created** (decision D-LIC is open), so `npm run docs:check -- --final` fails by design. **`pgg_dev` remains at migration 0004; migrations 0005 to 0010 and the seed are NOT applied to it**, pending separate approval.
  - **Carried forward, open:** **EX-1** (blocks the final submission; teardown re-seeds the legacy integration, so a reset does not resolve it), V-01, V-02 (the exception; not V-02.visibility, the S5 test file), task 20, Alert delivery (an Alert is shown, never sent), the landing-page dashboard, the NOTICE files of the Apache-2.0 development tools and 56 optional platform builds (pointed upstream, not reproduced) in the third-party notices, the S2 to S5 evidence limitations (the last full run is the S4 baseline `ci-s4-final`), and the monitoring and counting limitations.
  - Review: the reset runbook dry-run on a local environment (the sequence of `docs/RESET.md` was run as real processes against `pgg_reset_check` by `O-02.reset-cli.test.ts`; a person's own rehearsal is still yours); tests O-01, O-02, P-06, A-03 and H-07 implemented (they are); measured performance numbers recorded (**no**: the run was not performed); documentation complete (yes, except the license and the notice texts); `check:secrets` clean (yes).
  - No push, publish or deploy without your instruction.

---

## Notes

### Test Coverage Map

Every design test (§10.2) and every planning-added test is mapped to the task that implements it. "Implemented" in this plan means the test is written. No test has been executed.

| Test | Task | Test | Task | Test | Task |
|---|---|---|---|---|---|
| A-01 | 6.2 | C-09 | 18.1 | M-01 | 22.1 |
| A-02 | 14.6 | C-10 | 14.1 | M-02 | 22.1 |
| A-03 | 27.3 | G-01 | 14.5 | O-01 | 27.2 |
| A-04 | 2.2 | H-01 | 17 | O-02 | 27.2 |
| B-01 | 7.3 | H-02 (write) | 11.3 | O-03 | 23 |
| B-02 | 5.1 | H-02 (hosted) | 18.1 | P-01 | 11.1 |
| C-01 | 11.1 | H-03 | 11.3 | P-02 | 6.2 |
| C-02 | 6.2 | H-04 | 11.3 | P-03 | 11.3 |
| C-03 | 14.1 | H-05 | 18.3 | P-04 | 11.3 |
| C-03a | 14.1 | H-06 | 18.3 | P-05 | 6.3 |
| C-03b | 14.1 | H-07 | 27.1 | P-06 | 27.2 |
| C-03c | 14.1 | H-08 | 18.3 | Q-01 | 3.4 |
| C-04 | 14.3 | H-09 | 18.1 | Q-02 | 3.3, 7.4 (extended in 12.2, 23) |
| C-05 | 10.1 | H-10 | 11.3 | R-01 | 11.1 |
| C-06 | 11.1 | I-01 | 14.1 | R-02 | 11.1 |
| C-07 | 11.1 | I-02 | 14.2 | S-01 | 14.3 |
| C-08 | 14.1 | I-03 | 14.4 | S-02 | 14.3 |
| K-01 | 11.1 | K-03 | 18.1 | S-03 | 18.3 |
| K-02 | 11.2 | K-04 | 18.1 | S-04 | 14.3 |
| T-01 | 23 | U-01 | 25 | | |

**Planning additions:**

| Test | Task | Purpose |
|---|---|---|
| N-01 | 5.2 | Authentication failures |
| K-05, H-15, H-16, H-17 | 18.1, 18.1, 18.3, 18.1 | Approved at the S4 preflight and now design tests (design 10.2): crash after the provider answered; reservation races; concurrent first release; uncertain reservation COMMIT |
| A-01 (hosted extension) | 18.1 | A failing reservation audit event gives no request, no reservation and no provider call |
| H-timeout (caller abort), release.boundary, bootstrap, H-outbox.registry | 19.1, 18.3, 18.1, 19.2 | D7 caller abort leaves the gateway work running; no import path to the model adapter; both sweepers wired in the production bootstrap; the operation registry and the outbox |
| H-11 to H-14 | 18.3 | Now design tests: first-release confirmed denial is permanent; later-release denial affects one attempt; infrastructure failure isn't a denial; undetermined applicability withholds one attempt |
| release.classifier | 18.2 | Release-outcome classification |
| Lookup-no-receipt assertion | 11.3 | Behavior 1 |
| db.roles, operator.seed, tx.helpers, logger.redaction, admission, export.contract | 2.1, 4.2, 6.1, 1.3, 27.1, 12.2 | Supporting checks |
| s1-flow, s2-approval, s2-refund, s3-governance, s4-draft, s4-outbox, s5-monitoring, s5-views | 7.2, 10.2, 12.1, 15, 19.1, 19.2, 22.2, 24 | Slice end-to-end flows |
| docs:check | 30 | Submission documentation |

All 71 design tests are mapped (the 62 above plus K-05, H-15, H-16 and H-17 from S4, and M-03, M-04, V-02.visibility (the test, not the V-02 exception), V-03 and T-02 from S5; M-05 is a planning addition of the S5 repair). TC-001 to TC-031 in `docs/implementation-notes.md` are covered by these tests and the slice end-to-end flows.

---

### Blockers and decisions

#### Resolved: B1 (undetermined applicability at release)

Resolved with option (a) and recorded as DES-B1: a confirmed denial on first release permanently withholds the result; indeterminate applicability withholds only the current attempt, returns POLICY_APPLICABILITY_UNKNOWN, keeps the result pending release and routes the finding for review; infrastructure and policy-engine failures preserve the committed state. No new request state was added. See R32.10, R32.19, R33.4, design §3.7 and tests H-11 to H-14.

#### Decision D-LIC: license choice (needed before task 30; does not block S1 to S5)

The submission requires a visible open-source license. I won't choose one on your behalf.

#### Note: live-model provider (optional)

Task 20 needs a provider endpoint and key in your local `.env`. No automated task depends on it.

No other requirement or design conflict was found during planning.
