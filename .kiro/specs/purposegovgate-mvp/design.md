# Design Document: PurposeGovGate MVP

## Overview

This design implements the approved requirements baseline in `.kiro/specs/purposegovgate-mvp/requirements.md` (Requirements 1 to 34), which is authoritative. `docs/implementation-notes.md` was used as proposed input only, and `docs/requirements-original.md` as history. Where this design chooses a mechanism, it cites the requirement criteria the mechanism satisfies, written "R13.14" for Requirement 13, criterion 14.

The design is deliberately small:

- **One governance server** owns all governed state, executes every local effect itself, and makes every hosted model call.
- **One deterministic demo agent** (SupportRefundAgent v1.0) holds no database access and talks to the server only through the authenticated Gateway.
- **Seeded configuration** replaces inventory editors. A single validated configuration document, applied by an audited Administrator action, registers assets, Permissions, Policy rules, and monitoring settings. There are no per-type CRUD screens.
- **A small set of explicit human actions:** approve or reject, suspend or resume, reassign an owner, revoke a Permission, change alert status, apply configuration, and export evidence.

Section 12 lists the places where design work found a requirement that needs your decision. No requirement is weakened silently.

---

Section numbers in cross-references (for example "section 3.2") refer to the numbered subsections below. The top-level headings follow the Kiro design template. Their subsections keep the numbering used in review: 1 architecture, 2 trust boundaries, 3 execution and concurrency, 4 state machines, 5 idempotency, 6 hosted calls, 7 audit and monitoring, 8 operations, 9 UI, 10 testing, 11 delivery slices, 12 requirement issues.

## Architecture

### 1.1 Recommended stack

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript on Node.js 22 LTS, everywhere | One language for server, agent, UI, MCP, and CLI. Shared Zod schemas and reason-code enums remove a class of drift bugs. |
| Python | **Not needed** | Nothing in the baseline requires it. Adding it would mean a second toolchain and a second set of dependency audits. |
| Backend | Fastify 5 HTTP server | Small, explicit plugin model for separate auth per route group, schema validation hooks, and good performance. No hidden server-action or edge runtime semantics. |
| Database | PostgreSQL 16 | Provides everything the concurrency design needs: transactional DDL, row locks (`FOR UPDATE NOWAIT`), shared and exclusive advisory locks, unique constraints, triggers, and role grants for append-only audit. |
| Data access | Kysely (typed SQL builder) over `pg`, with plain SQL migrations | Transactions, locks, and isolation stay visible in code. No ORM unit-of-work hiding commit order. |
| Validation | Zod schemas shared by server, agent, and UI | One definition for request schemas, configuration documents, and API responses. Unknown fields are rejected (R10.3). |
| Frontend | React 18 SPA built with Vite, served as static files by the server | No server rendering needed. The bundle contains no secrets. |
| Human authentication | Username and password for pre-provisioned synthetic accounts (argon2id hashes); server-side sessions in PostgreSQL; httpOnly, Secure, SameSite=Strict cookie; CSRF token on state-changing requests | Meets R9.2, R9.6, R9.10, R24.6 and R24.10 without SSO. |
| Agent authentication | Integration API key (256-bit random, stored as SHA-256 hash) sent as a bearer token by the agent runtime | R9.1, R9.5. |
| Requester identity | System-issued Requester Session Reference (opaque, 256-bit random, stored hashed), bound to requester account, integration, generation, and a 15-minute expiry | R9.11, R9.12. |
| Model adapter | Direct HTTPS `fetch` to one OpenAI-compatible chat-completions endpoint (base URL and model in configuration), plus a deterministic fake provider for tests and offline demos | No vendor SDK, so no hidden SDK retries (R32.5). The fake provider makes tests deterministic. |
| MCP | `@modelcontextprotocol/sdk` stdio server that calls the server's read-only HTTP API with a scoped, expiring, revocable read token (section 2.6) | R22. The MCP process has no database credentials or driver and can't bypass governance. |
| Tests | Vitest (unit and integration against a real PostgreSQL), fast-check (property tests), Playwright with axe-core (end-to-end and accessibility), autocannon (performance) | See section 10. |
| Deployment | One Docker image, run as two processes (`server`, `agent`) on a single small host, plus a managed PostgreSQL instance. Operator access is by shell on the host (for example `fly ssh console` on Fly.io, or `docker exec` on any Docker host) | Single server instance by design (section 8.6). Nothing is deployed in this phase. |

**Trade-offs accepted:**

- **PostgreSQL instead of SQLite.** SQLite would remove a managed service, but it lacks shared and exclusive advisory locks, row-level `NOWAIT` locking, and role grants. All three are central to R13.14, R13.15, R14 and R16.
- **No Next.js.** It would merge UI and API, but its server actions and caching make transaction boundaries and long provider calls harder to reason about.
- **A single global governance lock (section 3.2).** It serializes governance changes against all executions. That is ample for a single-tenant demo, and it is easy to verify. Keying the lock per use case is a later optimization; it is not needed for the MVP.
- **A deterministic demo agent.** The agent uses scripted intent routing, not an LLM planner, so every model call is a governed Hosted Model Operation made by the server (R32). Agent "intelligence" is limited to drafting, which is the point of the demo.

### 1.2 Components

```mermaid
flowchart LR
  subgraph Browser
    UI[React SPA<br/>no secrets]
  end
  subgraph Host["Single host (one image)"]
    subgraph ServerProc["server process"]
      HAPI[Human API /api/v1<br/>session cookie + CSRF]
      GW[Gateway /gw/v1<br/>integration key + requester ref]
      RAPI[Read API /api/v1/read<br/>read-only token]
      PE[Policy engine<br/>pure functions]
      EX[Execution service<br/>commit point, reservation]
      MA[Model adapter<br/>fetch, no retries]
      WK[Workers: expiry sweeper,<br/>dispatch sweeper, monitor]
    end
    subgraph AgentProc["agent process"]
      AG[SupportRefundAgent v1.0<br/>deterministic, no DB access]
    end
    CLI[Operator CLI<br/>host shell only]
  end
  DB[(PostgreSQL 16)]
  LLM[(Hosted model provider)]
  MCP[MCP stdio server<br/>developer machine]

  UI -- HTTPS --> HAPI
  HAPI -- internal HTTP + agent inbound key --> AG
  AG -- HTTPS + integration key --> GW
  GW --> PE --> EX --> DB
  EX --> MA -- HTTPS --> LLM
  WK --> DB
  RAPI --> DB
  MCP -- HTTPS + read token --> RAPI
  CLI -- direct DB, operator role --> DB
```

### 1.3 Proposed repository layout

```text
purposegovgate/
├── .kiro/specs/purposegovgate-mvp/{requirements.md, design.md}
├── apps/
│   ├── server/        # Fastify: human API, Gateway, read API, workers, operator CLI entry
│   ├── agent/         # SupportRefundAgent v1.0 (deterministic), calls the Gateway only
│   ├── web/           # React + Vite SPA
│   └── mcp/           # read-only MCP stdio server
├── packages/core/     # policy engine, canonicalization, reason codes, precedence,
│                      # redaction, explanation templates, shared Zod schemas
├── config/            # governance.seed.json (synthetic, no secrets), monitoring defaults
├── db/migrations/     # plain SQL
└── docs/
```

### 1.4 Route groups and authentication

| Route group | Caller | Authentication | Allowed operations |
|---|---|---|---|
| `/gw/v1/*` | Agent runtime only | Integration bearer key, plus `X-PGG-Requester-Session` for action intake | Submit an action, execute an AUTHORIZED action, retrieve hosted output, query status by ID or key. Nothing else (R1.6, R8.10). |
| `/api/v1/*` | Humans in the browser | Session cookie plus CSRF token | Views, approval decisions, suspension, owner reassignment, Permission revoke, configuration apply, alert status, export, demo chat. |
| `/api/v1/read/*` | MCP server | Scoped, expiring, revocable read token mapped to one authorized human account (section 2.6) | GET only. Mirrors the R22.1 tools. Every call is authorized against the account's current roles and the token's scopes (R22.3). |
| Operator CLI | Operator on the host | Host shell access plus configured `PGG_OPERATOR_ID` | Seed, reset phases, inspect, exit maintenance, issue MCP tokens. **No HTTP endpoint exists** (R29.5). |

A request that presents the wrong credential type for its route group is rejected and audited (R1.6, R8.10, R9.5).

---

## Components and Interfaces

### Component responsibilities

| Component | Owns | Never does |
|---|---|---|
| `apps/server`: Gateway (`/gw/v1`) | Authenticating the integration and requester, action intake, idempotency resolution, commit points, reservations, release, status lookups | Trust body identity fields; expose governance mutations to agents |
| `apps/server`: Human API (`/api/v1`) | Login and sessions, views, approval decisions, governance actions, export, demo chat relay | Accept integration keys; return secrets to JavaScript |
| `apps/server`: Read API (`/api/v1/read`) | GET-only data for the MCP tools, authorized per call | Any write |
| `apps/server`: workers | Expiry sweeper, dispatch sweeper, monitor, process heartbeat | Change Permissions, Policy, suspension or approvals because of an Alert (R18.14) |
| `apps/server`: operator CLI | Seed, reset phases, maintenance, MCP tokens | Run as an HTTP endpoint |
| `packages/core` | Policy engine, canonicalization, keyed digest, precedence tables, redaction, explanation templates, Zod schemas | I/O of any kind |
| `apps/agent` | SupportRefundAgent v1.0: deterministic intent routing, idempotency-key generation and retention, status polling, `/execute` after approval | Hold database credentials; call the model provider directly |
| `apps/web` | The views in section 9.1 | Hold any credential except the HttpOnly cookie, which JavaScript can't read |
| `apps/mcp` | Six read-only MCP tools calling the read API | Hold database credentials or write scopes |

### Interface summary

| Interface | Method and path | Caller | Notes |
|---|---|---|---|
| Action intake | `POST /gw/v1/actions` | Agent | Body: action fields, `idempotency_key`, `environment_generation`, `correlation_id`. Header: requester session reference. Section 3.3. |
| Execute | `POST /gw/v1/actions/{id}/execute` | Agent | AUTHORIZED requests only. Section 3.4. Body: optional `approval_id` only (R14.3, R14.4); no business parameters. |
| Approval queue | `GET /api/v1/approval-tasks` | Browser (owner) | Fresh session; at most 50 PENDING tasks the caller is currently eligible to decide, with only the queue fields. Each decision is authorized independently. |
| Output Release Request | `POST /gw/v1/actions/{id}/release` (agent); `POST /api/v1/requests/{id}/release` (the Requester's own account in the UI draft preview) | Agent, or Requester | Same scope; fresh recheck on every call; may be repeated while the stored output exists; never calls the provider; `Cache-Control: no-store`. Section 3.7. |
| Status | `GET /gw/v1/actions/{id}/status`, `GET /gw/v1/actions/by-key/{key}/status` | Agent | Status DTO only. Section 5.4. |
| Session | `POST /api/v1/login`, `POST /api/v1/logout`, `GET /api/v1/session` | Browser | Section 2.5 |
| Demo chat | `POST /api/v1/demo/chat` | Browser (`demo-requester`) | Server issues the Requester Session Reference and relays the turn to the agent. Section 2.1. |
| Approval decision | `POST /api/v1/approval-tasks/{id}/decision` | Browser (owner) | Body: `APPROVE` or `REJECT`, the `request_digest` shown, optional comment. No approver ID. |
| Governance actions | `POST /api/v1/governance/{suspensions,suspension-requests,owners,permissions/revoke,config/apply,risk-tier-proposals/{id}/decision,blocked/{id}/reevaluate,blocked/{id}/invalidate}` | Browser (authorized roles) | All T_govern (section 3.2.4), except Suspension Request submission |
| Governance reads (S3 amendment) | `GET /api/v1/governance/state`, `GET /api/v1/governance/config` (Administrator), `POST /api/v1/governance/config/diff` (Administrator; a read, no lock) | Browser | Fresh session, object-level filtering by role and owner assignment, redacted, every list bounded. `suspension-requests/{id}/withdraw` and `suspension-requests/{id}/decision` and `suspensions/{id}/resume` complete the set. There is no release route for blocked requests. |
| Alerts | `POST /api/v1/alerts/{id}/status` | Browser (Reviewer, Administrator) | R18.12 |
| Views and export | `GET /api/v1/...`; `POST /api/v1/requests/{id}/export` | Browser | Export: Auditor or Administrator (R19.6) |
| Read API | `GET /api/v1/read/{agents,agents/{id}/scope,approvals/pending,requests/{id}/audit,alerts,decisions/{id}/explanation}` | MCP | Section 2.6 |
| Agent inbound | `POST /agent/v1/turns` (internal network only) | Server | Authenticated with `AGENT_INBOUND_KEY` |
| Model provider | `POST {MODEL_BASE_URL}/chat/completions` | Server model adapter | Section 6.1 |

Gateway responses carry the Decision or status as a business result with HTTP 200. Response-Only Results use the HTTP statuses listed under Error Handling.

---

## Data Models

PostgreSQL schema `pgg`. Every status column has a CHECK constraint matching the glossary set, and a transition guard function rejects transitions not listed in section 4. Tables written only under exclusive L1 are marked **(G)** and carry the protocol trigger of section 3.2.3.

| Group | Tables and key columns | Key constraints |
|---|---|---|
| Environment | `system_state` **(G)** (`environment_generation` uuid, `mode`, `reset_phase`, `digest_key_id`, `entered_by`) | Singleton row |
| Identity | `accounts` (`id`, `username`, `display_name`, `password_hash`, `roles[]`, `active`); `sessions` (`id_hash`, `account_id`, `csrf_secret`, `created_at`, `last_seen_at`); `integrations` **(G)** (`id`, `agent_id`, `key_hash`); `requester_session_refs` (`ref_hash`, `account_id`, `integration_id`, `environment_generation`, `expires_at`); `mcp_tokens` (section 2.6) | Unique `username`; hashes only, never raw values |
| Registry and policy | `agents`, `use_cases`, `use_case_owners` (`use_case_id`, `role`, `account_id`), `datasets` (with classified `fields`), `tools`, `models`, `vendors`, `use_case_assets`, `permissions`, `policy_rules` (`rule_id`, `revision`, six scope fields, `enforcement` jsonb, `documentation`), `policy_versions`, `config_versions` (`version`, `document` jsonb, `applied_by`), `suspensions`, `risk_tier_proposals` (section 4.7), `monitoring_config_versions`, `phrase_lists`; all **(G)**. `suspension_requests` is not (G). | Unique (`use_case_id`, `role`) on owners; scope fields CHECK exact identifier or `*` (R30.1, R30.2) |
| Requests | `action_requests` (`id` uuidv7, `environment_generation`, `integration_id`, `requester_account_id`, `agent_id`, `action_class` LOCAL_READ, LOCAL_WRITE or HOSTED, `material_params` jsonb, `request_digest`, `digest_key_id`, `scope_values` jsonb, `status`, `previous_status`, `primary_reason_code`, `correlation_id` (not unique), `idempotency_key`, `client_timestamp`, `created_at`, `dispatched_at`); `idempotency_mappings` (section 5.1) | Status CHECK; mapping primary key (section 5.1) |
| Decisions | `decisions` (`id`, `request_id`, `kind` INITIAL, REEVAL_COMMIT, REEVAL_APPLICABILITY or REEVAL_RELEASE, `decision`, `primary_code`, `findings` jsonb, `applicable_rule_set` jsonb, `policy_version`, `decided_by` POLICY_ENGINE or HUMAN, `created_at`) | One INITIAL per request; never updated (R11.15) |
| Approvals | `approval_tasks` (`id`, `request_id`, `use_case_id`, `required_role`, `status`, `expires_at`, `decided_by`, `decided_at`); `approvals` (`id`, `task_id`, `request_id`, `request_digest`, `approver_account_id`, `approver_role`, `policy_version`, `applicable_rule_set`, `expires_at`, `status`, `invalidation_reason`, `consumed_at`) | Unique `request_id` on both; CHECK `approver_account_id <> requester_account_id` through a trigger (R12.13) |
| Execution | `execution_attempts` (`attempt_id`, `request_id`, `kind`, `outcome`, `created_at`); `operation_receipts` (`request_id` PK, `outcome_reference`, `operation_type`, `completed_at`, `completion_status`, `target_ref` nullable; written in the commit-point transaction; no Material Parameters, customer data or model output); `dispatch_leases` (`request_id` PK, `owner_process`, `heartbeat_at`); `model_outputs` (`request_id` PK, `output`, `output_sha256`; protected, never exported, retained for the generation's lifetime); `late_results` (`request_id`, `received_at`, redacted summary; evidence only, never releasable); `draft_checks` (`request_id`, `length_ok`, `phrase_matches`, `phrase_list_version`, `failing`) | Unique `attempt_id` (section 3.6) |
| Fixtures | `support_tickets_demo`, `product_kb_demo`, `hr_records_demo`, `refund_requests_demo` (`id`, `request_id` unique, `amount_minor`, `currency`, `target_id`; all INTERNAL), `customer_messages_demo` (`synthetic = true`, `delivered = false`) | `refund_requests_demo.request_id` unique, a second guard for R14.1 |
| Audit and monitoring | `audit_events` (section 7.1); `monitor_processed` (`event_id` PK); `alerts` (`check_id`, `agent_id`, `resource_id`, `operation`, `status`, `config_version`, `threshold`, `observed_value`); `alert_evidence` (`alert_id`, `event_id`) | Partial unique open-alert index (section 7.4); unique (`alert_id`, `event_id`) |
| Operations | `process_heartbeats` (`process`, `instance_id`, `heartbeat_at`) | — |

---

## Trust boundaries

### 2.1 Identity derivation

| Identity | Source of truth | Never trusted from |
|---|---|---|
| Agent | Integration key, mapped server-side to one registered integration and agent (R9.1) | Body `agent_id`; a mismatch gives CALLER_IDENTITY_MISMATCH (R9.4) |
| Integration | The same key | Body fields |
| Requester | Requester Session Reference, validated for issuer (this deployment), expiry, the requester account it names, binding to the presenting integration, and the current generation (R9.11, R34.19) | Body `user_id`; bare user IDs are rejected (R9.12) |
| Approver and other humans | Server-side session from the login cookie (R9.2) | Body `approver_id` (removed from the API) |
| Operator | Host shell access plus `PGG_OPERATOR_ID` from host secrets, recorded in audit events (R15.3, glossary "Operator") | Anything over HTTP |

**Requester Session Reference flow:**

1. A logged-in human sends a chat message to `/api/v1/demo/chat`.
2. The server issues a reference bound to that account, the demo integration, and the current generation, and stores only its hash.
3. The server forwards `{message, reference, generation, requester_handle}` to the agent process over the internal network, authenticated by `AGENT_INBOUND_KEY`. `requester_handle` is an HMAC (keyed by `REQUESTER_HANDLE_SECRET`) over the generation, the integration and the requester account. It only lets the agent correlate its own pending operations across turns. It is not an authorization token, never reaches the browser, and is not part of the Material Parameters digest.
4. The agent presents the reference to the Gateway.

**What the browser holds.** The browser holds two things (section 2.5):

- its HttpOnly human-session cookie, which page JavaScript can't read;
- a per-session CSRF token. JavaScript can read it, but it is useless without the cookie.

JavaScript never receives:

- integration credentials;
- Requester Session References (requester delegation references);
- MCP tokens;
- model provider keys;
- any other server secret.

The Requester Session Reference exists only server-side and on the internal server-to-agent hop.

A refreshed human session gets a new Requester Session Reference for the same account, so the Idempotency Scope (which uses the account, never the reference) is unchanged (R34.2). Every retry is still fully authenticated: the integration key and the current Requester Session Reference are validated again on each submission (R9.5, R9.11). A retry carrying an expired or invalid reference never resolves to the original request (R10.11, R34.17).

### 2.2 Authorization context

The Gateway derives authorization context from server state only:

- the agent and its single linked use case (R5.9);
- the Approved Purpose (R8.6);
- Permissions, Policy rules and Rule Scope values;
- lifecycle and suspension state;
- the requester account.

Agent-declared fields (Declared Purpose, requested fields, action parameters) are inputs to evaluate. They are never trusted as facts.

### 2.3 Accounts and separation of duties

- Seed configuration provisions synthetic accounts: `demo-requester`, `demo-business-owner`, `demo-data-owner`, `demo-security-owner`, `demo-legal-owner`, `demo-admin`, `demo-reviewer` and `demo-auditor`. Passwords come from host secrets at seed time and are hashed; they never appear in the repository (R17.4, R24.10).
- There is no self-registration (R24.10).
- Separation of duties compares **account IDs**: approver ≠ Requester (R12.13). One person with two accounts can't be detected; the limitations view says so (R25.4).

### 2.4 Secrets

| Secret | Holder | Rule |
|---|---|---|
| `PGG_APP_PASSWORD` | Server process | Password of the `pgg_app` role. The server builds its connection URL from `PGG_DB_HOST`, `PGG_DB_PORT`, `PGG_DB_NAME` and this password. The app role can't update or delete audit rows (section 7.1). An optional `DATABASE_URL` overrides this application connection only. |
| `PGG_OPERATOR_DB_PASSWORD` | Operator CLI only | Password of the `pgg_operator` role, used only by the CLI. The CLI never uses the application or owner credential. |
| `PGG_OWNER_PASSWORD` | Migrations and database creation only | Password of the `pgg_owner` role. Server and agent code never read it. |
| `INTEGRATION_KEY` | Agent process | The server stores only its hash. |
| `AGENT_INBOUND_KEY` | Server and agent | Internal hop only. |
| `REQUESTER_HANDLE_SECRET` | Server only | Key for the `requester_handle` HMAC. The agent receives handles, never the key. |
| `DIGEST_KEY` | Server | HMAC key for Request Digests. Never exported (section 5.2). |
| `SESSION_SECRET` | Server | Cookie signing. |
| `MODEL_API_KEY` | Server | Used only by the model adapter. |
| Demo account passwords | Host secret store at seed time | Hashed in the database. |

The SPA bundle, browser-visible responses, fixtures, seed configuration, audit events, logs and exports contain none of these (R17.1). The logger (pino) has redaction paths for `authorization`, cookies and the requester-session header, and never logs raw request bodies. A Content-Security-Policy header blocks third-party script origins.

### 2.5 Browser session, cookie and CSRF controls (R9.2, R9.9, R9.10)

**Session cookie:**

- Name `__Host-pgg_session`. The `__Host-` prefix forces `Secure`, `Path=/`, and no `Domain` attribute.
- Attributes: `HttpOnly`, `Secure`, `SameSite=Strict`.
- The cookie value is a 256-bit random session ID. The server stores only its SHA-256 hash, with the account, the CSRF secret, the creation time, and the last-activity time.
- Idle timeout 30 minutes; absolute lifetime 8 hours; the ID is rotated at login to prevent session fixation.
- Logout deletes the server-side row.

**Local development:** on `http://localhost`, browsers reject `Secure` cookies. Only when `NODE_ENV=development` and the origin is localhost does the server use a non-prefixed name without `Secure`. Deployed builds refuse to start if HTTPS isn't configured (R9.9).

**CSRF:**

- **Synchronizer token.** `GET /api/v1/session` returns a per-session CSRF token in JSON. The SPA sends it in an `X-CSRF-Token` header on every state-changing request, and the server compares it in constant time with the secret stored for the session. The token isn't a credential on its own: it is useless without the HttpOnly cookie.
- **Origin check.** State-changing requests must carry an `Origin` header equal to the configured public origin.
- **JSON only.** State-changing endpoints accept only `application/json`. CORS isn't enabled; the SPA is same-origin.
- **Login** is protected by the Origin check and a per-account and per-IP rate limit. The IP is used only in memory for rate limiting and is never written to audit events (R17.5).

**Headers:** a strict Content-Security-Policy (`default-src 'self'`, no inline script), `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, and HSTS on deployed hosts.

### 2.6 MCP read tokens (R22)

| Property | Design |
|---|---|
| Issuance | Only `operator mcp-token issue --account <id> --scopes <list> --ttl <days>`. The raw token (prefix `pggr_` plus 256 random bits, base64url) is printed once to the operator terminal and never stored or logged. |
| Storage | `mcp_tokens(id, account_id, token_hash SHA-256, display_prefix (first 8 characters), scopes text[], created_by_operator, created_at, expires_at, revoked_at, last_used_at)` |
| Scope | Only these read scopes exist: `read:agents`, `read:scope`, `read:approvals`, `read:audit`, `read:alerts` and `read:explain`. There are no write scopes. |
| Expiry | Default 7 days, maximum 30 days |
| Revocation | `operator mcp-token revoke <id>`, and automatic revocation when the mapped account is deactivated |
| Per-call authorization | Each `/api/v1/read/*` call resolves the hash; checks that the token is unexpired and unrevoked and the account active; then authorizes the call against both the token's scopes and the account's **current** roles, using the same rules as the UI (R22.3). For example, `get_pending_approvals` returns only tasks the account could see in the approval queue. |
| Redaction | Responses pass through the same DTO redaction as the UI (R17.2, R22.2). Findings are visible only to roles allowed by R11.13. |
| Logging | The `Authorization` header is redacted by the logger. Only `display_prefix` and the token ID appear in operational logs (R17.1). |
| No bypass | `apps/mcp` depends only on the MCP SDK and `fetch`. It has no database driver, no database URL, and no write endpoints. A dependency check in CI fails if `pg` or Kysely appears in its dependency tree (R22.2). |

---

## Execution and concurrency

### 3.1 Execution classes

| Class | Demo use | Where it commits |
|---|---|---|
| Local Governed Read | `support_tickets_demo`, `product_kb_demo` reads | Inside one Execution Commit Point transaction; records returned after commit (R31.3, R31.6) |
| Local Governed Write | Refund into `refund_requests_demo`; publication into `customer_messages_demo` (outbox) | Inside one Execution Commit Point transaction (R31.6) |
| Hosted Model Operation | Drafting a reply | A Dispatch Reservation transaction, then a provider call outside any transaction, then a result transaction, then a release transaction (R32) |

All Demonstration Fixtures live in the same PostgreSQL database as governance state (R31, glossary "Local Governed Write"). Atomicity is claimed only for that database (R31.18, R25.4).

### 3.2 Serialization mechanism (R13.14, R13.15)

#### 3.2.1 Connection ownership

- Every governed transaction runs on one pooled `pg` connection, checked out for the whole transaction through Kysely's `db.transaction().execute(trx => …)`. Every statement inside uses `trx`. No second connection is used while a transaction is open.
- The only exception is the uncertain-commit check (section 3.6). It runs on a fresh connection, after the original transaction's outcome became unknown.
- Two helpers, `withExecutionTx(kind, fn)` and `withGovernanceTx(fn)`, are the only ways to open a governed transaction. Each records its L1 mode in `AsyncLocalStorage`. Calling either helper while a governed transaction is active throws, so there is no nesting.
- Only **transaction-scoped** advisory locks are used: `pg_advisory_xact_lock_shared` and `pg_advisory_xact_lock`. PostgreSQL releases them at commit or rollback, so a pooled connection returned to the pool can never leak a lock. Session-level advisory locks are forbidden; a lint rule rejects them.

#### 3.2.2 Isolation level and snapshot behavior

- All governed transactions run at **READ COMMITTED**. This is deliberate. Under READ COMMITTED, PostgreSQL takes a new snapshot at the start of **each statement**.
- The first statement of every governed transaction acquires L1. Every governance-state read is a later statement, so its snapshot is taken **after** L1 was granted.
- **Why that read sees the required current state.** A transaction holding exclusive L1 is a governance mutation. PostgreSQL makes a transaction's commit visible (it is recorded in the commit log and removed from the running-transaction set) **before** it releases the transaction's locks, including transaction-scoped advisory locks. A shared L1 request queued behind that mutation is therefore granted only after the mutation's effects are visible to new snapshots. Every read statement issued after the grant sees them.
- **The converse.** A mutation's exclusive L1 is granted only after every earlier shared holder has committed or rolled back. The mutation's later read statements therefore see those executions' effects.
- **Why not REPEATABLE READ or SERIALIZABLE.** Those levels fix the snapshot at the first statement, which here is the lock acquisition itself. The snapshot would be taken when the transaction *started waiting*, before the conflicting mutation committed, and the transaction would then evaluate stale state. So the design must not raise isolation for governed transactions.
- Test C-03a (section 10.2) checks this visibility property empirically, so the design doesn't rely on documentation alone.

#### 3.2.3 Locks and their total acquisition order

Every waiting lock acquisition follows this order. A transaction acquires each item at most once and never goes back to an earlier item.

| Order | Lock | How it is taken | Who takes it |
|---|---|---|---|
| O1 | **L1 governance lock** on the constant key `GOV` | `pg_advisory_xact_lock_shared(GOV)` (execution paths) or `pg_advisory_xact_lock(GOV)` (governance mutations). Always the first statement. The mode is fixed for the transaction. | Every governed transaction |
| O2 | Idempotency key | Implicit wait in `INSERT … ON CONFLICT DO NOTHING` when a concurrent uncommitted transaction holds the same key | T_intake only |
| O3 | **L2 request rows** | `SELECT … FROM action_requests … FOR UPDATE` (with `NOWAIT` on execution attempts), always in **ascending `id` order** when more than one row is taken | Execution paths (one row), governance mutations (many rows) |
| O4 | Approval-task and approval rows | `FOR UPDATE`, ascending `id`, and only for requests already locked at O3 | Decisions, commit points, closures, invalidations |
| O5 | Alert rows | `FOR UPDATE` or upsert conflict lock | Monitor worker and alert-status changes only. These transactions never take O3 or O4. |

**Writes that don't wait:**

- New-row inserts into fixtures, decisions, Re-evaluation Records, audit events, execution attempts, dispatch leases and model outputs use server-generated UUID keys, so they never conflict with each other.
- Their foreign-key checks take `FOR KEY SHARE` only on parent request rows that the same transaction already locked at O3, or created itself.

**Governance tables are written only under exclusive L1.** These are agents, use cases, lifecycle state, suspensions, Permissions, policy rules and versions, owner assignments, configuration versions, monitoring configuration, phrase lists, risk-tier proposals and `system_state`.

- Execution paths read them without row locks. Exclusive L1 is what protects them.
- A `BEFORE INSERT OR UPDATE OR DELETE` trigger on each of these tables checks `pg_locks` for an exclusive advisory lock on `GOV` held by the current backend, and raises an error otherwise. This is defense in depth against a code path that forgets the protocol.

**No upgrade.** A transaction never moves from shared to exclusive L1. An execution path that finds it needs a governance change ends its transaction, and a separate `withGovernanceTx` performs the change.

Execution paths may write only request-scoped rows: the request, its Decision and Re-evaluation Records, its task and approval, fixture rows, attempts, leases, model outputs, and audit events. Setting a request to BLOCKED_PENDING_REVIEW at revalidation (R13.12) is such a request-scoped write, so it needs no upgrade.

#### 3.2.4 Every governance mutation path

| Path | L1 | Row locks after L1 (ascending ID) | Criteria |
|---|---|---|---|
| Suspend or resume an Agent | Exclusive | Affected open requests, then their tasks and approvals | R27.3 to R27.19 |
| Suspend or resume an Action Category | Exclusive | Same, filtered to the category and use case | R27.14, R27.17 |
| Agent or Use Case lifecycle transition (through configuration apply) | Exclusive | Same | R27.19, R27.20 |
| Owner reassignment, including atomic replacement | Exclusive | Requests whose task or approval needs that role | R6.8, R12.22 |
| Permission revoke | Exclusive | Requests whose approvals the Permission authorizes | R8.9, R30.6 |
| Configuration apply (registry, Permissions, policy rules including documentation-only edits, thresholds, phrase lists) | Exclusive | Requests whose approvals or tasks are affected under Rule Applicability | R30.3 to R30.8, R18.20 |
| Risk-tier downgrade: create, and approve-and-apply | Exclusive | Requests affected by the resulting high-impact classification | R7.6, R7.7 (section 4.7) |
| Reviewer invalidation of a blocked request | Exclusive | That request, task and approval | R30.9, R30.17 |
| Re-evaluation of blocked requests | Exclusive | The blocked requests being re-evaluated | R30.10 to R30.15 |
| Apply a Suspension from a Suspension Request | Exclusive | As for suspension | R27.8, R27.11 |
| Maintenance entry and exit (operator CLI) | Exclusive | None | R29.9, R29.20 |
| Seed and teardown (operator CLI, processes stopped) | Exclusive | None | R29.4 |

**Serialized but not governance mutations:**

| Path | Locking |
|---|---|
| Approval decision (T_decide) | Shared L1, then O3, then O4 |
| Suspension Request submit or withdraw | Shared L1. It writes only `suspension_requests`, which has no enforcement effect (R27.11). |
| Alert status change | O5 only |
| MCP token issue or revoke, login and logout | Their own tables; no governance or request locks |

#### 3.2.5 Bounded waits

| Setting | Execution paths | Governance mutations | Operator maintenance entry |
|---|---|---|---|
| `lock_timeout` (`SET LOCAL`) | 2 s | 5 s | 30 s, which lets in-flight execution transactions finish |
| L2 on T_commit and T_reserve | `NOWAIT` | n/a | n/a |
| `statement_timeout` | 5 s | 15 s | 60 s |
| Role default `idle_in_transaction_session_timeout` | 10 s | 10 s | 10 s |
| Pool checkout timeout | 3 s | 3 s | n/a |

`idle_in_transaction_session_timeout` ensures that a stalled application transaction can't hold L1 indefinitely.

#### 3.2.6 Error handling

| SQLSTATE or condition | Where | Handling |
|---|---|---|
| `55P03` lock not available, on L1 | Execution path | Transaction rolled back; nothing changed. Response-only HTTP 503 "governance change in progress", with `Retry-After: 1`. |
| `55P03` on the idempotency key (O2) | T_intake | ACTION_IN_PROGRESS (R34.9) |
| `55P03` on L2 | T_commit or T_reserve | ACTION_IN_PROGRESS (R14.6) |
| `55P03` on L2 | T_decide, T_release, T_result, T_close | Rolled back. Busy response; the caller retries. T_result keeps its lease; the dispatch sweeper resolves it (section 6.2). |
| `55P03` | Governance mutation | Rejected with state unchanged; the UI offers retry |
| `40P01` deadlock detected, or `40001` serialization failure | Any | Rolled back, so this is a **confirmed transient rollback**: request state unchanged (R31.9). Audited best-effort (R15.13). Never retried automatically on an execution path; the caller decides. |
| `57014` statement or lock timeout | Any | Rolled back; treated like `40P01` |
| Connection lost **before** COMMIT was sent | Any | The server aborts the transaction on disconnect, so this is a definite rollback; treated like `40P01` |
| Connection lost **during** COMMIT | T_intake, T_commit, T_reserve | Uncertain; section 3.6 reconciliation |

#### 3.2.7 What the protocol guarantees

**Serialization (R13.14).** For every Action Request, each governance mutation is ordered either entirely before or entirely after each of that request's commit points, reservations and release rechecks. An execution ordered after an applicable mutation evaluates the mutated state. A mutation ordered after a committed execution can't alter that execution's effect or evidence (R27.16). This comes from L1 lock compatibility and the snapshot rule in section 3.2.2, not merely from the use of transactions (R13.15).

**Deadlocks: a bounded guarantee, not an absolute claim.**

- Among PurposeGovGate transactions that follow this protocol, *lock-order* deadlocks between L1, request rows and approval rows can't arise. Every waiting acquisition follows O1 to O5, multi-row locks are taken in ascending ID order, and any acquisition that could break the order uses `NOWAIT` or `SKIP LOCKED` instead of waiting.
- PostgreSQL can still report `40P01` in cases outside that ordering argument, for example interactions involving internal index or foreign-key locks, or an operator session running ad hoc SQL.
- Every wait is bounded by `lock_timeout` and `statement_timeout`.

So the actual guarantee is: **no unbounded wait; any deadlock or timeout aborts at least one transaction with a full rollback; the abort is reported as a confirmed transient failure; and request state is left exactly as it was.** Tests C-06 and C-07 check this.

**No locks across hosted-model calls (R32.3).**

- T_intake or T_reserve commits, releasing L1 and every row lock, before the provider call starts. T_result opens a new transaction after the call returns.
- The model adapter asserts that no governed transaction is active in `AsyncLocalStorage` before calling `fetch`.
- Test C-09 checks, during a fake provider call, that the server backend holds no advisory or row locks in `pg_locks`.

**Cost.** Exclusive mutations briefly pause all executions. With one use case and human-speed governance changes, this is acceptable for the MVP. Keying L1 per use case would be a later optimization; the MVP doesn't need it.

### 3.3 Intake transaction (R10, R11, R31.3 to R31.5, R31.19, R32.1, R34)

The Gateway's `POST /gw/v1/actions` runs exactly one transaction, T_intake. Before it starts, authentication and schema validation run outside any transaction (R9.5, R10.3).

1. `withExecutionTx('intake')`: set the section 3.2.5 timeouts; take shared L1 (O1).
2. Read `system_state`, in a statement after L1 (section 3.2.2). In maintenance, roll back and return ENVIRONMENT_RESET_IN_PROGRESS (R29.10). If the request names a different generation, roll back and return ENVIRONMENT_GENERATION_MISMATCH (R34.19).
3. Check identity fields in the body against the authenticated identity; on mismatch return CALLER_IDENTITY_MISMATCH (R9.4).
4. Validate the Requester Session Reference. If it is invalid, record an INCOMPLETE request **without** an idempotency mapping (R10.11, R34.17), commit, and return.
5. Canonicalize the Material Parameters and compute the keyed digest (section 5.2).
6. `INSERT INTO idempotency_mappings (...) ON CONFLICT DO NOTHING RETURNING request_id` with a freshly generated UUIDv7 request ID.
   - **No row returned:** read the existing mapping. A different digest gives IDEMPOTENCY_KEY_CONFLICT (R34.5). The same digest resolves to the original request, which is returned as section 5.4 specifies, without re-evaluation (R34.6).
   - **Lock timeout:** a concurrent first submission is still uncommitted, so return ACTION_IN_PROGRESS (R34.9).
7. Evaluate with the policy engine (section 4.5): produce Findings, the Primary Reason Code (R33.1), the Applicable Rule Set, and Rule Scope values (R30.11).
8. Insert `action_requests` (Material Parameters, digest, scope values), `decisions` (initial Decision with all Findings), and Audit Events. Then branch on the Decision:
   - **DENY or UNKNOWN_OR_INCOMPLETE:** status DENIED or INCOMPLETE (R31.19).
   - **REQUIRE_APPROVAL:** status AWAITING_APPROVAL, and insert an `approval_tasks` row as PENDING (R12.1). If the task insert fails, the whole transaction rolls back (R12.23).
   - **ALLOW for a local read or write:** run commit-point steps 4 to 7 of section 3.4 inside this same transaction (R31.3).
   - **ALLOW for a hosted operation:** write the Dispatch Reservation (section 6.1, step 1) inside this same transaction (R32.1).
9. Commit.

If the commit fails, see section 3.6.

The idempotency mapping, the request, its Decision, any local effect or reservation, and their audit events become durable together or not at all (R10.10, R34.3).

### 3.4 Execution Commit Point (explicit attempt on an AUTHORIZED request, R31.6)

`POST /gw/v1/actions/{id}/execute` runs T_commit:

1. Take shared L1; check maintenance and generation.
2. `SELECT … FOR UPDATE NOWAIT` on the request. A conflict gives ACTION_IN_PROGRESS.
3. **Eligibility.** EXECUTED gives ACTION_ALREADY_EXECUTED plus the outcome reference and, for writes, the recorded operation receipt; reads return status only (R14.5, R14.8, section 5.4). Any other terminal status returns the recorded code (R31.2). AWAITING_APPROVAL gives HUMAN_APPROVAL_REQUIRED. BLOCKED_PENDING_REVIEW gives POLICY_APPLICABILITY_UNKNOWN. A supplied approval ID is checked for APPROVAL_ALREADY_USED and APPROVAL_REQUEST_MISMATCH without changing the target (R14.3, R14.4). The order follows R33.3.
4. **Revalidation.** Re-run the full policy evaluation against current state (R13.1), recompute the digest from stored parameters (R13.3), and verify the approval: APPROVED, `expires_at > now()`, unconsumed, the same digest, the approver still holds the role, and the approver is not the Requester (R13.2, R13.10). Record a Re-evaluation Record with all Findings (R11.15, R13.4).
5. Insert the Pre-Execution Audit Record (authorization and intent) (R16.4).
6. `UPDATE approvals SET status='CONSUMED' WHERE id=$a AND status='APPROVED'`. This must affect exactly one row, otherwise roll back (R14.2).
7. Apply the fixture mutation (or read). Insert the execution evidence, the data-access or tool-call record (R15.5, R15.6), and the outcome event. Set the request to `EXECUTED` (R13.11). Insert an `execution_attempts` row with `attempt_id` and outcome COMMITTED.
8. Commit.

**If a step fails.** The transaction rolls back, so neither the effect nor any success evidence exists (R31.7). A new short transaction, T_close, then records the result:

| Failure | T_close records | Criteria |
|---|---|---|
| Revalidation failed | Request DENIED, or EXPIRED when the approval expired, with the Primary Reason Code; the approval INVALIDATED or EXPIRED | R31.10 |
| Deterministic operation failure | Request FAILED; the approval INVALIDATED, not consumed | R31.11 |
| Confirmed transient failure (serialization, deadlock, connection refused before commit, audit insert failure) | Nothing; the request stays AUTHORIZED and a Response-Only Result is returned. An explicit retry runs the full commit point. | R31.9, R16.5 |

If T_close itself can't be written, the request stays AUTHORIZED and the next attempt re-runs everything (R31.12).

### 3.5 Transaction boundary summary

| Transaction | Lock | Writes, all-or-nothing |
|---|---|---|
| T_intake | L1 shared | Idempotency mapping, request, initial Decision with Findings, audit events; plus one of: approval task, local effect with execution evidence, or Dispatch Reservation |
| T_commit | L1 shared, L2 NOWAIT | Re-evaluation Record, intent audit, approval consumption, fixture effect, EXECUTED, execution evidence, attempt row |
| T_close | L1 shared, L2 wait | Terminal status, approval invalidation or expiry, audit event |
| T_reserve (explicit hosted) | L1 shared, L2 NOWAIT | Re-evaluation Record, intent audit, approval consumption, DISPATCHED, dispatch lease |
| T_result | L1 shared, L2 wait | RESULT_RECORDED, FAILED or OUTCOME_UNKNOWN (only if still DISPATCHED), model output, redacted summary, draft check, audit event, lease release |
| T_release (original call and every Output Release Request) | L1 shared, L2 wait | Re-evaluation Record, release-attempt audit event, and for RESULT_RECORDED: EXECUTED or OUTPUT_WITHHELD. Output returned only after commit. |
| T_decide (approval) | L1 shared, L2 wait | Task APPROVED or REJECTED, approval row, request AUTHORIZED or DENIED, audit event |
| T_govern (any governance mutation, section 3.2.4) | L1 exclusive, L2 wait in ascending ID order, then tasks and approvals | The mutation, every dependent invalidation and closure, audit events (R16.11) |
| T_sweep (expiry and dispatch sweeper) | L1 shared; L2 `FOR UPDATE SKIP LOCKED LIMIT 50`, so it never waits | EXPIRED or OUTCOME_UNKNOWN on each claimed request and its task or approval, audit events (R31.13, R32.7) |
| T_monitor | O5 only (no L1, no request rows) | Alert upsert, evidence, and `monitor_processed` rows (section 7.4) |

### 3.6 Uncertain commit responses (R31.8)

Every T_commit, T_reserve and T_intake writes a unique `attempt_id` inside the transaction (`action_requests.intake_attempt_id` for T_intake, `execution_attempts.attempt_id` for T_commit). A missing `attempt_id` immediately after a connection failure is not proof of rollback: the answer stays unconfirmed, and while the transaction may still commit, its row lock makes any retry get ACTION_IN_PROGRESS rather than a second effect. If the driver reports an error during COMMIT that is not a definite rollback (connection reset, socket timeout):

1. The server doesn't retry. It opens a fresh connection and looks up `attempt_id`.
2. **Found:** the transaction committed. Return the committed result.
3. **Not found after one bounded re-check (about 1 second):** return a Response-Only "outcome unconfirmed" error. No further attempt runs on that request until a status read confirms its committed state (R31.8).

On the caller side, the agent never blindly resubmits. It queries status by request ID if it has one, or by Idempotency Key if it doesn't, and resubmits only with the same key and identical parameters (R31.17, R34.21). Because the mapping is unique and committed together with the effect, a resubmission after a lost response resolves to the original request (R34.3, R34.6).

### 3.7 Protected output release (R32.10, R32.11, R32.13 to R32.18, R33.4)

The same T_release procedure serves the original call (when the provider answered within the timeout) and **every** Output Release Request. Retrieval may be repeated while the stored output exists. There is no retrieval counter.

**Steps:**

1. **Authenticate**, outside any transaction:
   - the agent path requires the integration key, a valid Requester Session Reference for the request's requester account, and the current generation;
   - the UI path requires the Requester's own human session and a CSRF token;
   - the request must belong to the caller's Idempotency Scope, or to the caller's account (R32.11).
2. Begin `withExecutionTx('release')`: take shared L1 and check `mode` and the generation. In MAINTENANCE, return ENVIRONMENT_RESET_IN_PROGRESS with no output (R29.10).
3. Lock the request row (L2, wait with timeout).
4. **Status gate.** Continue only if the status is RESULT_RECORDED or EXECUTED **and** a `model_outputs` row exists. Every other case returns status with **no output**: DISPATCHED, OUTCOME_UNKNOWN (including requests with an appended late result), FAILED, OUTPUT_WITHHELD, or a missing output. Nothing is fabricated or substituted (R32.9, R32.15).
5. **Fresh recheck.** Apply the R33.4 conditions (AGENT_NOT_ACTIVE through TOOL_ACCESS_NOT_APPROVED) against current state, and record a `REEVAL_RELEASE` Re-evaluation Record with all Findings. The recheck has three possible results:
   - **Passes:** no Hard Authorization Denial and applicability is determinable.
   - **Confirmed denial:** at least one Hard Authorization Denial Finding is true. A confirmed denial always takes precedence over undetermined applicability.
   - **Undetermined applicability:** no denial is confirmed, but Rule Applicability can't be evaluated safely (R33.4).

   Infrastructure failures, Policy Engine exceptions and audit-write failures are **not** recheck results (R32.19). They abort the transaction before any status change (section 3.2.6).
6. **Outcome:**

   | Status | Recheck | Result | Status after | Output in response |
   |---|---|---|---|---|
   | RESULT_RECORDED | Passes | Released | EXECUTED | Yes |
   | RESULT_RECORDED | Confirmed denial | Withheld permanently | OUTPUT_WITHHELD (terminal) | No (R32.10) |
   | RESULT_RECORDED | Undetermined applicability | Withheld for this attempt only; `POLICY_APPLICABILITY_UNKNOWN`; finding recorded and routed for review | RESULT_RECORDED (unchanged, still pending release) | No (R33.4) |
   | EXECUTED | Passes | Released again | EXECUTED (unchanged) | Yes, the **same** stored bytes (R32.13) |
   | EXECUTED | Confirmed denial (for example revocation or suspension since the last release) | Withheld for this attempt | EXECUTED (unchanged) | No (R32.13) |
   | EXECUTED | Undetermined applicability | Withheld for this attempt; `POLICY_APPLICABILITY_UNKNOWN` | EXECUTED (unchanged) | No (R33.4) |
   | Either | Infrastructure failure, Policy Engine failure, or audit-write failure | Whole transaction rolled back; Response-Only Result | Unchanged | No (R32.16, R32.19) |

   **Undetermined applicability: routing.** In a separate best-effort transaction (when the audit store is writable), the server records an `OUTPUT_RELEASE_REVIEW_NEEDED` audit event carrying the Finding. The Governance actions view lists these events for the Use Case's Security Owner and Administrators. No new request state and no release control exist. The next explicit Output Release Request performs the complete recheck again; nothing is released or redispatched automatically, and no manual bypass exists (R32.11, R32.14).
7. **Evidence.** Insert an `OUTPUT_RELEASE_ATTEMPT` audit event in the same transaction, with the decision (RELEASED, WITHHELD or NOT_AVAILABLE), the primary code, the attempt ID and `output_sha256`, but never the output itself. Read the stored output inside the transaction.
8. **Commit, then respond.** The response body is written only after the commit succeeds. If the commit fails or its outcome is uncertain, no output is returned, only a Response-Only Result (R32.16).
9. **Headers.** Every response containing output, data records or an Operation Receipt carries `Cache-Control: no-store` and `Pragma: no-cache` (R32.18).
10. **Wording.** The audit wording is "output returned in response". The System never records or claims that the client received it (R32.17).

**No inference on retrieval.** The release module has no import path to the model adapter; a lint boundary rule enforces this, and test H-05 counts provider calls. Retrieval can't invoke, dispatch or redispatch the provider (R32.14).

**Rejected attempts.** Attempts rejected before the transaction (authentication failure, maintenance, generation mismatch) are audited best-effort (R15.13), so every attempt that reaches the server leaves evidence whenever the audit store is writable.

**Availability.** Stored outputs are kept for the lifetime of the environment generation. After a reset they are gone, and old-generation calls receive ENVIRONMENT_GENERATION_MISMATCH (R34.19).

**Limits.** Output already returned in a response can't be recalled. The limitations view states this (R25.4).

**Data-read release.** A Local Governed Read is authorized and executed in the same transaction that returns the records, so no separate recheck is needed. Retries of a completed read return status only, never the records (R14.8, R34.8). There is no release endpoint for dataset reads.

---

## State machines

The state sets are the glossary sets. The transition lists below are the implementation's allowed-transition tables; any other transition is a programming error, rejected by a database CHECK plus a transition guard function. `docs/implementation-notes.md` section 14 has a derived table cross-referenced to criteria.

### 4.1 Action Request

```mermaid
stateDiagram-v2
  [*] --> INCOMPLETE: intake, context missing or evaluation failed
  [*] --> DENIED: intake deny
  [*] --> AWAITING_APPROVAL: intake, high impact
  [*] --> EXECUTED: intake ALLOW, local, same call
  [*] --> FAILED: intake ALLOW, deterministic failure
  [*] --> DISPATCHED: intake ALLOW, hosted
  AWAITING_APPROVAL --> AUTHORIZED: accepted APPROVE
  AWAITING_APPROVAL --> DENIED: REJECT, invalidation
  AWAITING_APPROVAL --> EXPIRED: task expiry
  AWAITING_APPROVAL --> BLOCKED_PENDING_REVIEW: applicability unknown
  AUTHORIZED --> EXECUTED: commit point
  AUTHORIZED --> DISPATCHED: hosted reservation
  AUTHORIZED --> DENIED: revalidation fails, invalidation
  AUTHORIZED --> EXPIRED: approval expiry
  AUTHORIZED --> FAILED: deterministic failure
  AUTHORIZED --> BLOCKED_PENDING_REVIEW: applicability unknown
  BLOCKED_PENDING_REVIEW --> AWAITING_APPROVAL: clean re-evaluation
  BLOCKED_PENDING_REVIEW --> AUTHORIZED: clean re-evaluation
  BLOCKED_PENDING_REVIEW --> DENIED: change, invalidation, suspension
  BLOCKED_PENDING_REVIEW --> EXPIRED: expiry
  DISPATCHED --> RESULT_RECORDED: provider success
  DISPATCHED --> FAILED: provider-reported definite error
  DISPATCHED --> OUTCOME_UNKNOWN: timeout, crash, ambiguous error
  RESULT_RECORDED --> EXECUTED: release recheck passes
  RESULT_RECORDED --> OUTPUT_WITHHELD: release recheck fails
```

**Terminal states:** INCOMPLETE, DENIED, EXECUTED, FAILED, OUTCOME_UNKNOWN, OUTPUT_WITHHELD and EXPIRED (R31.2). Entering any terminal state other than EXECUTED invalidates the request's unconsumed approval or pending task in the same transaction (R31.14).

`BLOCKED_PENDING_REVIEW` stores `previous_status` so that a clean re-evaluation returns the request exactly where it was (R30.12).

### 4.2 Approval Task

PENDING → APPROVED, REJECTED, EXPIRED or INVALIDATED. All four are terminal.

A decision is accepted only if all of these hold inside T_decide:

- the task is PENDING;
- the request is not BLOCKED;
- the submitter is a human who currently holds the required role for that use case and is not the Requester;
- every material parameter is displayable (R12.4, R12.19, R12.20, R33.2).

Concurrent decisions serialize on L2. The second sees a non-PENDING task and gets APPROVAL_TASK_NOT_PENDING (R14.7).

**Task period (amendment, S2 closeout).** A task expires 24 hours after the server time of the transaction that creates it (T_intake). The requirements say "configured" (R12.9) and this design gave no default for tasks (the only 24-hour default here is for risk-tier proposals, section 4.7), so 24 hours is the MVP default approved by the reviewer. The period is validated startup configuration (`PGG_APPROVAL_TASK_EXPIRY_HOURS`, in hours, a positive number, at most 10 years; there is no configuration UI, live update or S3 configuration subsystem). The period is fixed at creation: `expires_at` is stored on the task row, so a restart with another value never rewrites an existing task. Polling, retries, refused or failed decisions and agent restarts never move it.

### 4.3 Approval

APPROVED → CONSUMED, EXPIRED or INVALIDATED. All three are terminal, and an approval is never returned to APPROVED (R27.12, R29.21, R30.14).

**Approval period (amendment, S2 closeout).** An approval is valid for 60 minutes after the server time of the T_decide transaction that records APPROVE (R12.10). It does not start at request time, task creation or the first execute attempt. The default of 60 minutes was approved by the reviewer and is validated startup configuration (`PGG_APPROVAL_VALIDITY_MINUTES`, in minutes, a positive number, at most 10 years), stored in `approvals.expires_at` when the approval is created, so a restart with another value never rewrites an existing approval. Nothing extends it. Both periods end at the instant `expires_at <= server time` (section 4.5), so at exactly `expires_at` the period is over. Server time is PostgreSQL's `now()`, the start time of the current transaction, and is never a client-supplied timestamp (R31.15).

`invalidation_reason` is one of APPLICABLE_POLICY_CHANGE, SUSPENSION, LIFECYCLE, OWNER_CHANGE, REVIEWER, REVALIDATION_FAILED, DETERMINISTIC_FAILURE or REQUEST_CLOSED. It selects APPROVAL_POLICY_CHANGED or APPROVAL_INVALIDATED (R13.6, R13.13).

### 4.4 Execution attempt

| Kind | States | Notes |
|---|---|---|
| Local | COMMITTED, or ROLLED_BACK | Rejected attempts (in progress, maintenance, ineligible) are responses, not rows. ROLLED_BACK is recorded in its own transaction when writable (R15.13). |
| Hosted | DISPATCHED → SUCCEEDED, PROVIDER_FAILED or UNKNOWN; SUCCEEDED → RELEASED or WITHHELD | One attempt per request (R32.4). |

### 4.5 Event handling for open requests

All of these run inside T_govern with exclusive L1, unless noted.

| Event | Effect on open requests | Code | Criteria |
|---|---|---|---|
| Agent suspended or leaves ACTIVE (DRAFT or RETIRED) | AWAITING_APPROVAL, AUTHORIZED and BLOCKED requests become DENIED; tasks and approvals INVALIDATED. DISPATCHED and RESULT_RECORDED requests are left alone; their output is withheld at release. | AGENT_NOT_ACTIVE | R27.13, R27.17 to R27.19 |
| Action Category suspended | Same, for requests in that category and use case | ACTION_CATEGORY_SUSPENDED | R27.14, R27.17 |
| Use Case leaves ACTIVE | Same, for every request of the use case | USE_CASE_NOT_ACTIVE | R27.19 |
| Integration retired | Same, for every open LOCAL request submitted through it (hosted-model requests excluded). The retired caller gets only the generic 401. Credential revocation alone closes nothing. | INTEGRATION_RETIRED | R2.5, glossary (approved correction) |
| Owner role reassigned | Tasks and approvals that need that role are INVALIDATED; requests DENIED | APPROVAL_INVALIDATED | R12.22 |
| Policy rule add, change or remove (enforcement content) | Rule Applicability (section 4.5.1) is evaluated against each open approval and task. Applicable: INVALIDATED and DENIED. Undetermined: BLOCKED. | APPROVAL_POLICY_CHANGED or POLICY_APPLICABILITY_UNKNOWN | R12.16, R30.3 to R30.8 |
| Documentation-only rule edit | Audit event only; no revision change | (none) | R30.7 |
| Permission changed, revoked or replaced | Treated as an Applicable Policy Change for the approvals it authorizes | APPROVAL_POLICY_CHANGED | R30.6 |
| Expiry (server time) | Checks treat `expires_at <= now()` as expired immediately. The sweeper (every 15 s) persists EXPIRED for tasks, approvals and requests, including BLOCKED ones. | APPROVAL_EXPIRED | R12.9, R30.16, R31.13, R31.15 |
| Reviewer, Administrator, or own Security Owner invalidates a blocked request | INVALIDATED and DENIED | APPROVAL_INVALIDATED | R30.9, R30.17 |
| Re-evaluation of a blocked request | Clean, with the approval valid: back to the previous status. Applicable change: DENIED. Expired: EXPIRED. Undetermined: stays BLOCKED. There is no manual release control. | (per row) | R30.9 to R30.15 |
| Resume after suspension | Only SUSPENDED goes back to ACTIVE. No permission or approval is restored. | (none) | R27.12, R27.15, R27.20 |

### 4.5.1 Rule Applicability and blocked-request tracking (S3 amendment, R30.3 to R30.17)

The earlier cross-reference to "section 5.5" was stale (5.5 is the generation boundary). The algorithm is derived only from R30.3 to R30.8 and lives in `packages/core/src/applicability.ts` as a pure function with no I/O.

For one changed rule (previous version `O`, new version `N`, either may be absent) and one open request with stored scope values `S` and the approval's (or the initial Decision's) Applicable Rule Set `R`:

| Case | Result | Criterion |
|---|---|---|
| `O` and `N` differ only in documentation | UNRELATED. Audit event only. No revision or Policy Version change. | R30.7 |
| `N` absent (removed) | APPLICABLE if the rule is in `R`, or `O`'s scope matches `S` | R30.3, R30.5 |
| `O` absent (added) | APPLICABLE if `N`'s scope matches `S`, whatever its enforcement | R30.4 |
| Changed (scope or enforcement) | APPLICABLE if the rule is in `R`, or `O`'s or `N`'s scope matches `S` | R30.3 to R30.5 |
| Otherwise | UNRELATED | R30.17 |
| `S`, `R` or the rule record unreadable or not valid | UNDETERMINED | R30.8 |

A scope field matches when it is the whole-field wildcard `*` or equals the request's value (R30.1). **Interpretation, stated openly:** a rule that governed an approval and whose scope is later narrowed so that it no longer matches is treated as APPLICABLE (the previous version applied, R30.3). This errs toward a fresh approval. Permission changes (R30.6): a Permission that is changed or revoked is APPLICABLE when its previous or new version matches the request's agent, resource, operation, environment and purpose. A newly added Permission only grants, so it is UNRELATED.

An infrastructure failure (database error, timeout) is never an applicability result. The mutation fails and rolls back whole; it is not recorded as UNDETERMINED and never becomes a denial.

**Blocked causes (no new table).** Each time a mutation leaves a request UNDETERMINED, it writes a `REEVAL_APPLICABILITY` Decision whose findings hold one structured `APPLICABILITY_BLOCK` cause: a cause ID, the configuration version, the kind (RULE or PERMISSION), the entity ID, and immutable snapshots of the previous and new records. Causes accumulate; a later clean change never removes an earlier one. A re-evaluation accounts for every cause since the last `APPLICABILITY_CLEARED` Decision, and only a result with no outstanding unresolved cause writes that clearing Decision and returns the request to `previous_status`. Decisions are ordered by `clock_timestamp()` then ID.

**Governance mutations under S3.** Configuration apply takes a full desired-state document of governance entities only (no accounts, credentials, integrations, fixtures or system state), an expected base configuration version, and a reason. The authoritative diff is computed after exclusive L1. Omitting an entity is rejected ("retire instead") except for policy rules. Any change that would lower a CRITICAL risk tier is never applied by `config/apply`: a submission containing exactly one such change and nothing else creates the proposal of section 4.7; a mixed submission is rejected whole with an actionable message. `config_versions.document` holds the governance document only. Versions that predate S3 have no stored document, and that absence is recorded explicitly (`document_absent_reason`), not reconstructed.

**Omission and retirement (review round 1).** Design 9.1 says removing an entry that has audit events is rejected with "retire instead". The implementation is stricter and simpler: omission of any vendor, model, use case, agent, dataset, tool or Permission is refused whether or not it has audit events, and retirement must be an explicit status edit (RETIRED, or REVOKED for a Permission). Only a policy rule may be omitted, because R30.3 treats a removed rule as an ordinary change; Decisions and Approvals refer to it by ID and revision in JSON without a foreign key, so they survive, and the removal event records the rule's previous record. An agent retired while suspended keeps its suspension row as history; for an agent, enforcement is the agent's own status, for an Action Category the open row is the marker.

**Governance lock timeout.** A governance mutation whose L1 acquisition times out is rejected with HTTP 503 and the stable code `GOVERNANCE_LOCK_TIMEOUT`, fully rolled back, with retry guidance. The transaction helper tracks the phase, so a `55P03` raised elsewhere (an L2 row wait) is not reported as an L1 timeout.

**Expiry display.** Request views derive a display-only label ("expiry time reached; recording pending") from `expires_at` and server time. The stored status is shown separately. The label is never an authorization input and never claims a transition the sweeper has not persisted.

**Sweeper scope.** T_sweep considers only AWAITING_APPROVAL, AUTHORIZED and BLOCKED_PENDING_REVIEW requests. DISPATCHED and RESULT_RECORDED requests are never expired by it (S4 defines their own expiry handling).

**Tier classification.** The policy engine as built does not consult the use-case Risk Tier, so a tier change has no evaluator effect and no applicability effect. This is documented, not invented around.

### 4.6 Policy engine

The policy engine lives in `packages/core`. It is a pure function:

`evaluate(request, trustedContext, registrySnapshot, policySnapshot, now) → { decision, findings[], primaryCode, applicableRuleSet, scopeValues }`

It has no I/O, so it is deterministic by construction (R11.2):

- Findings are produced for every check in a fixed list.
- The primary code is chosen by the R33 precedence tables, implemented once as ordered arrays.
- `now` is server time, passed in by the caller (R31.15).
- A unit property test confirms that identical inputs give identical output.
- Explanations come from a template table keyed by primary code, filled only from Findings (R11.14).
- Agent-facing responses for lifecycle codes use the generic template (R11.12).

### 4.7 Risk-tier downgrade from CRITICAL (R7.6, R7.7)

This is the only two-person governance edit in the MVP.

**Proposal.** A configuration apply that would lower a use case from CRITICAL does **not** change the tier. In a T_govern transaction it records a proposal:

```text
risk_tier_proposals(
  id, use_case_id,
  from_tier, to_tier, reason,               -- reason required (R7.7)
  base_revision,                            -- use-case version at proposal time
  proposed_change_digest,                   -- SHA-256 over the canonical proposed use-case record
  proposed_by_account,
  status,                                   -- PENDING | APPROVED_APPLIED | REJECTED | EXPIRED | STALE
  expires_at,                               -- default 24 h
  decided_by_account, decided_at
)
```

**Decision.** A Reviewer approves or rejects in the Governance actions view. The approval is bound to the proposal ID **and** the `proposed_change_digest` shown on screen, which the client sends back.

**Approve-and-apply** is one T_govern transaction (exclusive L1). Inside it, the server rechecks all of the following, and applies the tier change, plus any Rule Applicability effects of the new classification (section 4.5), only if every check passes:

- the proposal is PENDING and unexpired (server time);
- the reviewer currently holds the Reviewer role and **is not** `proposed_by_account`, so the requester/approver separation is enforced per account;
- the submitted digest equals `proposed_change_digest`;
- recomputing the digest from the stored proposal gives the same value;
- the use case's current version equals `base_revision`.

| Recheck fails because | Result |
|---|---|
| The base revision moved | Proposal set to STALE; tier unchanged; a new proposal is required |
| The digest doesn't match | Rejected; nothing changes |
| The approver is the proposer | Rejected with APPROVER_NOT_ELIGIBLE; nothing changes |
| The proposal expired | Proposal set to EXPIRED; tier unchanged |

Each outcome is audited. A missing reason, or no valid approval, leaves the tier CRITICAL (R7.7).

---

## Idempotency

### 5.1 Scoped unique key (R34.2, R34.4)

```sql
CREATE TABLE idempotency_mappings (
  environment_generation uuid   NOT NULL,
  integration_id         uuid   NOT NULL,
  requester_account_id   uuid   NOT NULL,
  idempotency_key        text   NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{16,64}$'),
  request_id             uuid   NOT NULL UNIQUE REFERENCES action_requests(id) DEFERRABLE INITIALLY DEFERRED,
  request_digest         bytea  NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (environment_generation, integration_id, requester_account_id, idempotency_key)
);
```

- The generation comes from `system_state`, the integration from the key, and the requester account from the validated reference. Body fields are never used, and neither is the session reference (R34.2).
- The insert is the first write in T_intake. The deferred foreign key lets the mapping row go in before the request row while both commit together (R34.3). A committed effect therefore always has its mapping.
- The primary key enforces uniqueness atomically. Concurrent same-key inserts block on the in-progress one; the 2-second `lock_timeout` turns that wait into ACTION_IN_PROGRESS (R34.4, R34.9). No status pre-check is used for enforcement.
- Mappings live as long as the generation (R34.18). A reset drops them with the environment.

### 5.2 Canonical Material Parameters and keyed digest

- **Canonical form:** RFC 8785 JSON Canonicalization of this object:

  ```json
  {
    "v": 1,
    "agent": "<id>",
    "agentVersion": "<semver>",
    "actionType": "...",
    "resource": "<id>",
    "resourceVersion": "...",
    "operation": "...",
    "fields": ["sorted", "unique"],
    "declaredPurpose": "...",
    "environment": "DEV",
    "trusted": {
      "integration": "<id>",
      "requesterAccount": "<id>"
    },
    "params": {
      "amountMinor": "1250",
      "currency": "GBP",
      "targetId": "TCK-1042"
    }
  }
  ```

  Amounts are integer minor units written as strings, currencies are uppercase ISO 4217, and strings are NFC-normalized.
- **Included (glossary "Material Parameters", clarified as DES-D1):** the immutable business parameters plus the stable, resolved authorization context. That context is the authenticated integration ID and the Requester's account ID, both resolved server-side.
- **Excluded:** raw credentials, tokens, Requester Session References, client timestamps, Correlation IDs, the Idempotency Key, and retry-variant transport metadata (headers, client IP, user agent, TLS details). The generation is also excluded from the digest, because it is already part of the Idempotency Scope.
- **Still validated on every submission:** the excluded items are not trusted or skipped. The integration key and Requester Session Reference are authenticated, and the generation is checked, on every submission and retry, before any idempotency resolution (section 3.3, steps 1 to 4).
- **Kept separate:** the Idempotency Key is the lookup key. The digest is the parameter-equality check. Neither is derived from the other.
- **Digest:** `HMAC-SHA-256(DIGEST_KEY, canonical_bytes)`, stored with `digest_key_id`. The key is fixed for a generation, so the digest recompute at execution time (R13.3) always uses the same key. A new generation gets a new key.
- **Exports** contain the digest and key ID but never the key, and they state that the digest can't be recomputed from the redacted content (notes 13.6; AR-N2).

### 5.3 Conflict and cross-scope isolation

- **Same scoped key with a different digest:** IDEMPOTENCY_KEY_CONFLICT. No evaluation and no effect. Audited when writable (R34.5). The response does not reveal the original request's parameters.
- **Different scope:** a different primary key, so a separate request. A lookup resolves only within the caller's own scope, and a key belonging to another scope gets the same not-found response as an unknown key (R34.14, R34.15).

### 5.4 Matching retry and lookup responses

Matching retries resolve to the original request (R34.6). The response depends on its status:

Every row below is reached only after the retry passes full authentication: integration key, a valid current Requester Session Reference, and the generation check. It also has to resolve within the caller's own Idempotency Scope. A matching key never substitutes for authentication.

| Original status | Response | Data or output returned? | Criteria |
|---|---|---|---|
| EXECUTED, write | ACTION_ALREADY_EXECUTED, request ID, outcome reference, plus the **Operation Receipt** recorded at commit. The receipt contains only request ID, outcome reference, operation type, completion timestamp, completion status and, where needed, the authorized synthetic target identifier (for example `TCK-1042`). It has no amount, currency, other Material Parameters, customer data or model output. Before returning it, the server re-runs the R33.4 conditions; if the caller is no longer authorized, it returns only the currently permitted status metadata and no receipt. There is never another effect. | Receipt only, when currently authorized. No dataset records. | R34.7, R34.22, R14.5 |
| EXECUTED, read | Status, outcome reference | **No** | R34.8, R14.8 |
| Being created, or L2 held | ACTION_IN_PROGRESS | No | R34.9 |
| INCOMPLETE, DENIED, FAILED, EXPIRED, OUTPUT_WITHHELD | Status and recorded primary code | No | R34.10 |
| AWAITING_APPROVAL, AUTHORIZED, BLOCKED | Current status; execution only through `/execute` | No | R34.11 |
| DISPATCHED within the model timeout | `in_flight`, with "outcome not yet known" | No | R34.12 |
| DISPATCHED past the timeout, or OUTCOME_UNKNOWN | `outcome_unknown`; never redispatched | No | R34.12, R32.8 |
| RESULT_RECORDED, hosted | `completed_pending_release`. This is a **known** result and is not labeled uncertain. | No. Output only through the Output Release Request (section 3.7). | R32.10, R32.11, R34.12 |
| EXECUTED, hosted (output already released) | `released`, with the outcome reference | No. The **same stored output** can be obtained again through the Output Release Request, with a fresh recheck and no provider call (section 3.7). | R32.11, R32.13, R32.14, R34.12 |
| Mapping storage unavailable or uncertain | Response-Only Result; nothing created | No | R34.13 |

**Lookup endpoints.** `GET /gw/v1/actions/{id}/status` and `GET /gw/v1/actions/by-key/{key}/status`:

- require integration authentication and a valid Requester Session Reference;
- resolve only within the caller's Idempotency Scope (for request-ID lookups, the request must belong to the caller's integration **and** requester account);
- return request ID, status, Primary Reason Code and outcome reference. They never return dataset records, model output or the Operation Receipt body, and they apply the lifecycle-detail limits (R11.12, R34.14, R34.16).

**Where content can come from:**

- The Operation Receipt is returned only on an authenticated matching resubmission or execute retry (the R34.7 and R14.5 paths), and only while currently authorized (R34.22).
- Model output is returned only by the Output Release Request.
- Dataset records are returned only in the original same-call read.

Possession of a key or request ID is never sufficient on its own. Responses carrying a receipt use `Cache-Control: no-store` (R32.18).

### 5.5 Generation boundary (R29.26, R34.19)

- `system_state.environment_generation` is a random UUIDv4, created when an environment is created after reset.
- Requester Session References embed the generation, and requests carry `environment_generation` in the body.
- Any mismatch on intake, execute, release, lookup or session reference returns ENVIRONMENT_GENERATION_MISMATCH before evaluation, without re-execution.
- Because the database is recreated, nothing from the old generation remains to execute.

---

## Hosted model calls (R32)

### 6.1 Flow

```mermaid
sequenceDiagram
  participant A as Agent
  participant G as Gateway / Execution
  participant D as PostgreSQL
  participant P as Provider
  A->>G: POST /actions (draft, idempotency key)
  G->>D: T_intake: mapping, request, decision ALLOW, intent audit, DISPATCHED, dispatch lease
  D-->>G: commit
  G->>P: one HTTPS request (timeout = model timeout, no retries)
  alt success response
    P-->>G: completion
    G->>D: T_result: RESULT_RECORDED, output, redacted summary, draft check, lease released
    G->>D: T_release: recheck, EXECUTED or OUTPUT_WITHHELD
    G-->>A: output, or withheld code
  else ambiguous (timeout, reset, 408/409/429/5xx, non-provider 4xx)
    G->>D: T_result: OUTCOME_UNKNOWN, lease released
    G-->>A: outcome_unknown
  else definite provider rejection (listed 4xx with provider error body)
    G->>D: T_result: FAILED
  end
```

1. **Reservation.** In T_intake (for ALLOW) or T_reserve (for AUTHORIZED, R32.2), the request becomes DISPATCHED with `dispatched_at`, and a `dispatch_leases` row is inserted with `owner_process` and a heartbeat. This commits before any network I/O (R32.1).
2. **Dispatch.** At most one outbound request per Action Request (R32.4). No database transaction is open during the call (R32.3). The adapter is plain `fetch`, with an `AbortController` timeout equal to `model_timeout` (default 30 s). Redirects are set to error, and there is no retry wrapper. The HTTP agent is configured with `keepAlive` only; no retrying agent is used (R32.5).
3. **Result classification (D2).** The adapter maps every outcome of the single dispatch attempt to exactly one class. When in doubt it chooses OUTCOME_UNKNOWN; this conservative choice is acceptable.

   | Observed outcome | Class | Request status | Why |
   |---|---|---|---|
   | HTTP 2xx, complete body, parses to the expected schema | Completed | RESULT_RECORDED | A known completed result. Never labeled uncertain. |
   | HTTP 2xx, complete body, but the content fails schema validation | Completed, unusable | FAILED (`MALFORMED_PROVIDER_RESPONSE`) | The provider responded completely, so the outcome is known. The output isn't stored or released. |
   | HTTP 400, 401, 403, 404, 413, 415 or 422 **and** a body in the provider's documented error format | **Definite provider rejection** | FAILED | The provider itself reported that it didn't process the request. |
   | HTTP 4xx **without** the provider's error format (for example from a proxy or gateway) | Ambiguous gateway response | OUTCOME_UNKNOWN | It can't be attributed to the provider. |
   | HTTP 408, 409, 429 or any 5xx | Ambiguous | OUTCOME_UNKNOWN | Processing may or may not have happened. |
   | HTTP 3xx (redirects aren't followed) | Ambiguous | OUTCOME_UNKNOWN | Something received the request. |
   | Abort at the model timeout; connection reset or closed before the full response; truncated body | Ambiguous transport failure | OUTCOME_UNKNOWN | The request may have been received. |
   | DNS, TCP connect or TLS failure | Transport failure, conservatively ambiguous | OUTCOME_UNKNOWN | `fetch` doesn't reliably prove that no bytes reached the provider. FAILED is also reserved for non-transient outcomes (glossary). |
   | Process crash at any point after the reservation | Unknown | DISPATCHED, then OUTCOME_UNKNOWN through the sweeper | R32.8 |

   In every class, the governed request is **never redispatched**, automatically or otherwise. A new invocation needs a new Action Request with a new Idempotency Key (R32.4). FAILED is used only where the outcome is known.
4. **Recording.** `UPDATE … SET status='RESULT_RECORDED' WHERE id=$1 AND status='DISPATCHED'`. If zero rows are affected (the sweeper already marked OUTCOME_UNKNOWN), the result is appended as late evidence; the request stays OUTCOME_UNKNOWN and the output is never released (R32.9).
5. **Output storage.** The full output and its SHA-256 go to `model_outputs`, a protected table excluded from audit events, exports and MCP. The redacted summary goes to the audit event (R15.7, R17.3). Output is stored only for RESULT_RECORDED. FAILED, OUTCOME_UNKNOWN and late results don't create a releasable `model_outputs` row. Late results are kept as evidence in a separate `late_results` table, which the release path can't read (R32.9, R32.15).
6. **Release.** T_release (section 3.7). It runs in the original call and on each later Output Release Request, and is always served from the stored row.

### 6.2 Crash and timeout recovery

- **Crash after the reservation, before or during dispatch:** the request stays DISPATCHED. The dispatch sweeper (every 10 s) marks requests DISPATCHED for longer than `model_timeout + 15 s` grace as OUTCOME_UNKNOWN and expires their lease. The request is **never redispatched**, even though a crash may have meant nothing was sent (R32.8). This limitation is stated in the UI and in exports.
- **Unwritable OUTCOME_UNKNOWN:** the request stays DISPATCHED, and status responses compute `outcome_unknown` from `dispatched_at` (R32.7).
- **Distinct outcomes shown to users and callers:** `in_flight`, `completed_pending_release`, `released` (EXECUTED), `failed`, `outcome_unknown` and `withheld`.

### 6.3 Claims

The UI, exports and limitations view state that the System makes at most one application-initiated dispatch attempt per request. They also state that:

- the System does not control provider-side execution or cancellation, and cannot recall inputs already sent (R32.12, R25.4, R29.25);
- retrieval returns the stored result and never reruns inference (R32.14);
- output already returned in a response can't be recalled, and a recorded release doesn't confirm client receipt (R32.17, R25.4).

---

## Audit and monitoring

### 7.1 Append-only controls (R16)

- `audit_events(seq bigint generated always as identity, event_id uuid, ts timestamptz, actor_id, actor_type, action, resource_type, resource_id, decision, reason_code, findings jsonb, correlation_id, policy_version, payload_summary jsonb, environment_generation)`.
- The app role `pgg_app` has `INSERT, SELECT` on `audit_events` only. A trigger raises an error on `UPDATE`, `DELETE` and `TRUNCATE`. Migrations and reset run as the owner role through the operator CLI.
- Corrections are new events that reference `event_id` (R16.3). Attempts to modify through the System are rejected and audited (R16.2).
- **Limitations, displayed in the limitations view:** these controls stop application-level changes only. A privileged database or host operator can still alter rows. An optional previous-hash chain detects some inconsistencies but is not tamper-proof (R16.9, R16.10, R25.4).
- **Ordering (D5).** Sequence allocation, per-request order, and global commit order are three different things:
  - **Sequence allocation.** `seq` comes from an identity sequence when a row is inserted, so it is monotonic in *allocation* order (R15.8). It isn't gap-free: a rolled-back transaction consumes values, and PostgreSQL sequences may skip values after a crash. The design never claims gap-free numbering.
  - **Per-request order.** Strict. All events of one request are written either in the transaction that creates the request or in later transactions that hold that request's L2 lock. Those transactions are serialized, so within one Correlation ID, ascending `seq` equals commit order. The request timeline relies only on this.
  - **Global commit order.** Not represented by `seq`. Two concurrent transactions can commit in the opposite order to their allocated `seq` values, so a reader can briefly see `seq` 12 before `seq` 11 becomes visible. Global views (audit search, exports) order by `seq` for presentation and say "allocation order, not commit order; gaps are normal".
  - **Consumers that must not miss events,** such as the monitor (section 7.4), never rely on `seq` being contiguous or commit-ordered.

### 7.2 Atomic governance mutations (R16.11)

Every governance mutation writes its audit event inside the same T_govern transaction. If the audit insert fails, the transaction rolls back and AUDIT_WRITE_FAILED is returned with state unchanged.

Rejections that create no state are audited in a separate best-effort transaction (R15.13). Operational logs (pino to stdout) are labeled operational and are never shown as audit evidence (R15.11).

### 7.3 Redaction, explanations and findings

- **One redaction module** in `packages/core`, driven by field classification from the registry. It is an allowlist: only PUBLIC and INTERNAL values pass. SENSITIVE and RESTRICTED values become `{field, classification}` (R17.2). Credentials and tokens are always dropped (R17.1).
- **It is applied at four boundaries:** the audit payload builder, response DTO serializers (UI, Gateway, MCP), the export writer, and the logger.
- **Identity minimization:** actor identity in audit events and exports is the account ID, display name and role only (R17.5). Session references appear only as non-usable hashes (R17.6).
- **Findings** are stored as `findings jsonb[]` with `{finding_id, check_id, code, detail}` on decisions, Re-evaluation Records and their audit events. External responses expose only the primary code (R33.6, R15.12).
- **Explanations** are deterministic templates (R11.14). AI text, if ever shown, is a separate labeled field and never feeds a Decision (R11.11).

### 7.4 Monitoring (R18)

The monitor worker is an in-process loop. Every 5 s it evaluates the checks against **Findings and check IDs**, not only primary codes (R18.27). All windows use server time.

**How it avoids missing events despite D5 ordering.** A plain `seq` cursor could skip an event whose transaction committed after a higher `seq` was already processed. The monitor avoids that without a cursor:

- It selects decision and Re-evaluation events that have `ts > now() - interval '5 minutes'` **and** no row in `monitor_processed(event_id PRIMARY KEY)`.
- It processes them in `seq` order and inserts each `event_id` into `monitor_processed` in the same transaction as any alert change.
- The window safely exceeds the longest possible governed transaction, which the timeouts in section 3.2.5 bound to well under one minute. Any committed event therefore becomes visible inside the window and is processed exactly once.

Rolling-window counts read the source tables by time, not by `seq` and not from the 5-minute ingestion window. See S5 amendment 7 for the restart-safe scan, the composite `monitor_processed` key and the half-open windows.

| Check | Input | Default threshold, labeled "demonstration default" |
|---|---|---|
| MON-REPEATED-DENIAL | DENY decisions and DENY Re-evaluation Records with the same agent, resource and operation | The third in a rolling 10 min |
| MON-UNAPPROVED-TOOL | Any TOOL_ACCESS_NOT_APPROVED Finding | Any one |
| MON-OUT-OF-SCOPE-DATA | DATASET_ACCESS_NOT_APPROVED or PROHIBITED_FIELD_REQUESTED Findings | Any one (CRITICAL if prohibited) |
| MON-DATA-VOLUME | `record_count` of the authoritative `EXECUTION_COMMITTED` audit event of a LOCAL_READ, once per request (S5 amendment 7) | More than 200 in a rolling 60 min |
| MON-TOOL-USAGE | Recorded attempts that began a commit point or reservation; polling and status queries excluded | More than 30 in a rolling 60 min |
| MON-COST | Synthetic unit cost per model invocation (committed reservation, including unknown outcomes) and per local tool invocation (execution attempt start), priced at the configuration version in effect when it began (S5 amendment 3) | More than 5.00 units per UTC day |
| MON-OUTPUT-CHECK | Computed in T_result: length outside 20 to 2,000 characters inclusive, or a case-insensitive literal substring match against the active phrase list (`demo-phrases-v1`). A draft counts once however many rules match. | Per draft |
| MON-OUTPUT-DRIFT | The last 20 recorded successful drafts | More than 25 %, and only once 20 drafts exist |

- **Deduplication:** a partial unique index on `alerts(check_id, agent_id, resource_id, operation) WHERE status NOT IN ('RESOLVED','FALSE_POSITIVE')`. A match upserts new evidence and the observed value (R18.10).
- **Recorded on each alert:** the `config_version`, threshold, window and observed value (R18.11).
- **Not evaluated:** if the worker can't read its inputs, it records "not evaluated" (R18.15).
- **Alerts never change anything.** The worker writes only to `alerts` and its cursor (R18.14).
- **Labels:** cost is labeled "synthetic estimate, not vendor billing" (R18.19). The phrase check is labeled a heuristic review signal, with the false-positive and false-negative statement (R18.21, R18.26).
- **Draft preview label:** customer-facing draft previews show "AI-generated draft. Requires human review before sending." (R18.22).
- **Configuration:** thresholds and phrase lists are versioned configuration rows. A change creates a new version plus an audit event (R18.20).

---

## Operations

### 8.1 System state and admission control

The `system_state` singleton holds `environment_generation`, `mode` (NORMAL or MAINTENANCE), `reset_phase`, and `entered_by`.

Every execution-path and governance transaction reads `mode` after taking L1. In MAINTENANCE, it rejects with ENVIRONMENT_RESET_IN_PROGRESS (R29.10).

Allowed during maintenance (R29.22):

- read-only views and status queries;
- the expiry sweeper and hosted result and unknown-outcome recording, until Quiescence;
- the Operator CLI.

### 8.2 Operator CLI

The CLI is invoked as `node apps/server/dist/operator.js <command>`. It requires host shell access, `PGG_OPERATOR_DB_PASSWORD` (the `pgg_operator` role's own credential, with the database location taken from `PGG_DB_HOST`, `PGG_DB_PORT` and `PGG_DB_NAME`), and `PGG_OPERATOR_ID`, which is written to every audit event the CLI records. It exposes no network listener.

| Command | Effect | Criteria |
|---|---|---|
| `seed --config config/governance.seed.json` | Load synthetic fixtures, accounts (passwords from host secrets) and configuration; create a generation | R24.1, R24.10 |
| `reset start` | Exclusive L1, set MAINTENANCE plus an audit event in one transaction. If the audit insert fails, the reset does not start. Holding L1 exclusive means every in-flight local transaction has already finished. | R29.9 |
| `reset status` | Show the Quiescence checklist and blockers | R29.19 |
| `reset drain --timeout 90s` | Wait for Quiescence (section 8.3). On timeout, abort: record an audit event, stay in MAINTENANCE, list blockers. | R29.11, R29.16, R29.18 |
| `reset export --out <path>` | Redacted, versioned JSON export with every DISPATCHED, unknown or unrecorded outcome marked. Refuses paths inside the repository or the web root. A failure aborts unless the operator skips. | R29.12, R29.13, R29.23 |
| `reset skip-export --confirm "SKIP EXPORT"` | Explicit skip, audited | R29.12 |
| `reset teardown` | Allowed only after Quiescence plus export or skip. **Quiescence is re-verified immediately before the drop**; if any heartbeat, lease or in-timeout dispatch reappeared, this is an abort. Drop and recreate the schema, migrate, seed, generate a new generation UUID and `DIGEST_KEY` ID, and write the first audit event with the generation. | R29.4, R29.7, R29.17, R29.26 |
| `reset abort` / Ctrl-C after `reset start` | Abort: audit event, stay in MAINTENANCE | R29.18, R29.24 |
| `maintenance inspect` | Blocking requests, leases, process heartbeats, unknown outcomes | R29.19 |
| `maintenance exit --confirm "EXIT MAINTENANCE"` | Exclusive L1, set NORMAL plus an audit event. Nothing restarts, replays, or is released. | R29.20, R29.21 |
| `mcp-token issue --account <id> --scopes <list> --ttl <days>` | Print a scoped, expiring read token once; store only its hash (section 2.6) | R22.3, R17.1 |
| `mcp-token revoke <token-id>` / `mcp-token list` | Revoke a token; list tokens by ID, display prefix, account, scopes and expiry (never the raw token) | R22.3 |

There is no HTTP, Gateway, MCP or UI route for any of these. A test asserts that the route table contains no reset or maintenance routes (R29.5, R29.6).

### 8.3 Quiescence (R29.11, R29.17)

`reset drain` declares Quiescence only when all of these are true:

1. `mode = MAINTENANCE` has been committed. Exclusive L1 guarantees that no Execution Commit Point is open.
2. No request is DISPATCHED within its model timeout. Overdue ones are marked OUTCOME_UNKNOWN by the CLI, which 29.22 permits before Quiescence.
3. No `dispatch_leases` row has a heartbeat within the lease TTL (20 s).
4. **No application process heartbeat** (`process_heartbeats`, written every 5 s by the server and agent processes) is newer than the TTL. In other words, the operator has stopped the `server` and `agent` processes, for example with `fly scale count 0`, and the CLI has observed them gone.

The fourth condition is what makes "no worker or callback can still mutate or release output" true by construction: the System uses no provider webhooks or callbacks, and no application process is running. A persisted OUTCOME_UNKNOWN is **not** treated as proof that the provider stopped processing. The reset only guarantees that this environment can no longer receive or act on the result (R29.17, R29.25).

**Drain timeout:** default 90 s, which is the model timeout plus grace plus one lease TTL. It is configurable. On timeout, the reset aborts safely and the System stays in MAINTENANCE. The operator can restart processes, which come up still in MAINTENANCE, so the UI shows a maintenance banner and read-only views (R29.19). The operator then inspects and either retries the reset or exits.

### 8.4 Reset order

1. `reset start`
2. `reset drain` (stop processes)
3. `reset export` or `reset skip-export`
4. `reset teardown`
5. Start processes.

The new environment begins in NORMAL with a new generation. Old-generation traffic gets ENVIRONMENT_GENERATION_MISMATCH. The shared public demo is never reset by cron or deploy hook; every reset is an explicit operator invocation (R29.15).

### 8.5 Evidence handling

Exports are written only to an operator-specified local path outside the repository and outside any web-served directory. `exports/` is in `.gitignore`. Exports are never uploaded automatically. The documentation covers access restriction and deletion after use (R29.14).

### 8.6 Downtime, inspection and explicit recovery after an abort (D3)

**Accepted downtime.** From `reset drain` until the new environment starts after teardown, the application processes are stopped and the UI is unavailable. This is documented in the reset runbook and announced on the demo host's status page or README. It is inherent in the Quiescence definition (R29.11, R29.17).

**Reset phases.** `system_state.reset_phase` moves through `STARTED`, `QUIESCENT`, `EXPORTED` or `EXPORT_SKIPPED`, then `TORN_DOWN`; `ABORTED` is the only alternative ending. Every transition is an audit event written by the CLI with the Operator identity. Cancelling, a drain timeout, an export failure, or Quiescence failing its recheck all lead to `ABORTED` (R29.16, R29.18, R29.23, R29.24).

**After an abort:**

1. **The System stays in MAINTENANCE** (R29.18). If the operator restarts the processes, they read `mode = MAINTENANCE` at startup and run in a restricted posture:
   - the Gateway and every state-changing human API return ENVIRONMENT_RESET_IN_PROGRESS;
   - the UI shows a maintenance banner and read-only views (dashboard, timelines, monitoring);
   - the expiry sweeper and dispatch sweeper run only while Quiescence hasn't been established (R29.22);
   - the monitor worker and output release stay off (R29.10).
2. **Inspection** (R29.19). `operator maintenance inspect` lists:
   - blocking requests (DISPATCHED within timeout, with age);
   - live dispatch leases and process heartbeats;
   - OUTCOME_UNKNOWN requests since `reset start`;
   - RESULT_RECORDED requests whose output hasn't been released;
   - the reset-phase history and the last audit events.

   Read-only UI views show the same data.
3. **Explicit recovery**, always an Operator command and always audited. There are two choices:
   - **Retry the reset:** run `reset drain` again from `ABORTED`, which starts a new drain attempt in the same maintenance period. The phase sequence then continues as normal.
   - **Return to service:** `maintenance exit --confirm "EXIT MAINTENANCE"` takes exclusive L1 and sets NORMAL. **Nothing resumes automatically** (R29.21): AUTHORIZED requests wait for an explicit `/execute`; RESULT_RECORDED outputs wait for an explicit `/release` with its recheck; overdue DISPATCHED requests are resolved to OUTCOME_UNKNOWN by the sweeper and are never redispatched; EXPIRED and INVALIDATED approvals stay terminal.

### 8.7 Deployment shape

There is one `server` process (single instance) and one `agent` process.

A second server instance is not supported in the MVP. The locks would still be correct, because they are database-level. However, Quiescence and heartbeat accounting assume a known process set, and the demo doesn't need horizontal scale. The server refuses to start if `process_heartbeats` shows another live server, unless it is in MAINTENANCE.

---

## UI and demonstration

### 9.1 Views

Each themed label is shown with its plain term (R21.6).

| View | Themed label | Contents | Criteria |
|---|---|---|---|
| Dashboard | — | Recorded Inventory summary (agents, use cases, datasets, tools, models, vendors, integrations) with owners and an "unlinked" flag; pending approvals; recent decisions in plain language with codes; active alerts; audit search; link to Limitations | R2.10, R2.11, R20.1, R20.2 |
| Agent detail | Coven registry | Identity, version, Approved Purpose, Risk Tier labeled "internal classification", owners (all roles a person holds), permitted datasets and fields, tools and operations, high-impact actions, recent actions, alerts | R1.7, R6.5, R6.7, R7.8, R8.11 |
| Scope | Circle of reach | Permission summary with expiry | R8.11 |
| Approval queue | Threshold | Grouped by owner and Risk Tier. Shows redacted material parameters (synthetic amount, currency, target ID, all INTERNAL), Requester, expiry, and approve and reject controls. Controls are hidden for the Requester, with the reason. | R12.3, R12.12, R12.14 |
| Request timeline | Black ledger | List view by `seq` (always), initial Decision, Re-evaluation Records, findings for authorized roles, hosted outcome labels, export button | R15.9, R20.4, R19 |
| Monitoring | Watchtower | Check definitions with inputs, thresholds, windows, demo-default labels and limitations; alerts and their status | R18.16, R18.18 |
| Governance actions | — | Suspend or resume (Administrator, or a Security Owner for their own use case), Suspension Requests (other owners), owner reassignment, Permission revoke, configuration apply (JSON editor with schema validation and a diff preview), risk-tier downgrade proposal and Reviewer decision (section 4.7), alert status | R6, R7.6, R7.7, R27, R30.2 |
| Demo console | — | Chat with SupportRefundAgent as `demo-requester`; scripted prompts for each scenario | R23 |
| Outbox | — | Entries labeled "synthetic, not delivered" | R28.6 |
| Limitations | — | Every R25.4 statement | R25.4 |

**Integration registration (R2.3), amendment.** `POST /api/v1/governance/integrations` (Administrator; session, CSRF and Origin as for other governance writes; exclusive L1) records name, Vendor, version, owner, description, Agent and status, and rejects a record naming each missing field (R2.4). `POST /api/v1/governance/integrations/:id/retire` is final and is the only way to end one (R2.5, R2.6; no delete). Neither accepts, creates or returns a credential, and the browser never receives a key. A credential is issued only by the operator command line (`issue-integration-key`, operator database role, exclusive L1): a 256-bit random key whose SHA-256 is stored, the plaintext printed once to the operator's terminal after commit, never re-issued automatically (revoke, then issue, or retire and register a new integration). The application role has no privilege on `key_hash`. Registration without a credential cannot authenticate. Every gateway path re-verifies the presented credential inside its transaction (after L1) or, for status reads, just before answering, so a committed retirement or revocation cannot be passed by an earlier pre-lock check. Retirement, under exclusive L1 and in one transaction with its audit event, closes the integration's open LOCAL requests (DENIED, task and approval INVALIDATED with reason LIFECYCLE, Reason Code INTEGRATION_RETIRED, a dedicated glossary code added by an explicitly approved semantic correction; it is not AGENT_NOT_REGISTERED) and leaves hosted-model requests and all completed effects, receipts and evidence untouched. A replacement is a new integration identity, not transparent rotation. Migration 0005 adds `version`, `owner_account_id` and `registered_by` (nullable: an operator-seeded row has no recorded version or owner) and makes `key_hash` nullable.

**Configuration apply** replaces inventory editors. It satisfies:

- the registration criteria (R1.1, R2.1, R2.2, R3.1, R4.1, R5.1) and their per-field validation errors (R1.2 and similar). **R2.3 (Integrations) is NOT satisfied by configuration apply** (amended in the S3 closeout): an integration is bound to a credential, so it is outside the governance document. See "Integration registration (R2.3)" below;
- "retire, don't delete" (R2.6, R3.5, R4.6, R5.7): removing an entry that has audit events is rejected with "retire instead";
- version history (R1.5, R5.6).

Each apply is one T_govern transaction, so the invalidation effects of section 4.5 happen atomically with it.

### 9.2 Primary refund workflow (R23)

1. Log in as `demo-requester` and open the Demo console. The dashboard shows SupportRefundAgent's purpose, owners and scope.
2. "Answer ticket TCK-1042": same-call ALLOW read of `support_tickets_demo`, then a hosted draft and release. The preview carries the AI-draft label.
3. "Look up HR record": DENY with DATASET_ACCESS_NOT_APPROVED. The HR request asks for no PROHIBITED field (R23.7). Repeating it reaches the third denial and raises MON-REPEATED-DENIAL (R23.15).
4. "Refund £12.50 for TCK-1042": REQUIRE_APPROVAL, with a task for the Business Owner. `demo-requester` tries to approve and gets REQUESTER_CANNOT_APPROVE (R23.19).
5. Log in as `demo-business-owner` and approve.
6. The agent sees AUTHORIZED through a status poll and calls `/execute`. The commit point runs, one row appears in `refund_requests_demo`, and the request becomes EXECUTED with an ALLOW Re-evaluation Record (R23.9).
7. Log in as `demo-auditor`: open the timeline and export the bundle (R23.16).

### 9.3 Secondary outbox scenario (R28)

"Publish draft to customer": REQUIRE_APPROVAL, approval, execute, and one outbox row labeled synthetic and not delivered. There is no network call (R28.4, R28.5).

### 9.4 Presentation (R21)

- Dark theme by default, with design tokens checked for WCAG 2.2 AA contrast in CI with axe-core.
- Full keyboard paths for the four core workflows, with visible focus.
- Text labels on every decision, severity and status (never color alone).
- System fonts for body text; no animation beyond reduced-motion-safe transitions; no sound, gore or game mechanics.
- Distinct loading, empty and error states (R20.5). The empty-alert copy says "no configured check has fired" (R18.18).

---

## Error Handling

Section 3.2.6 gives the database error mapping. This table gives the response contract seen by callers.

| Situation | Response | State effect |
|---|---|---|
| Business result: any Decision or status, including DENY, INCOMPLETE, ACTION_ALREADY_EXECUTED and IDEMPOTENCY_KEY_CONFLICT | HTTP 200 (409 for IDEMPOTENCY_KEY_CONFLICT) with `{decision or status, primary_reason_code, explanation, ids}` | As recorded |
| ACTION_IN_PROGRESS | HTTP 409, `Retry-After: 1` | None (Response-Only Result) |
| ENVIRONMENT_RESET_IN_PROGRESS | HTTP 503 | None |
| ENVIRONMENT_GENERATION_MISMATCH | HTTP 409 | None |
| Governance change in progress (L1 wait timed out) | HTTP 503, `Retry-After: 1` | None |
| AUDIT_WRITE_FAILED or storage unavailable | HTTP 503 | None; the rejection itself can go unrecorded (R10.12, R15.13) |
| Outcome unconfirmed after commit uncertainty (section 3.6) | HTTP 504 with `outcome_unconfirmed` and the request ID if known | None until a status read confirms the committed state |
| Authentication failure | HTTP 401, with no detail | None; audited when writable (R9.5) |
| Schema validation failure | HTTP 400, with field-level errors | None (R10.3) |
| CSRF or Origin failure | HTTP 403 | None |

Every Response-Only Result is a typed result inside the server, never a persisted status (R16.12). Unexpected exceptions roll back the open transaction and return HTTP 500 with a correlation ID only; details go to operational logs, redacted (R15.11, R17.1).

## Correctness Properties

These properties are what the tests in section 10.2 check. Each traces to requirements.

### Property 1: At most one local effect

For every request ID, at most one committed fixture effect exists (R14.1, R34.3).

**Validates: Requirements 14.1, 31.6, 34.3, 34.4**

Checked by: C-01, C-02, K-02, and the unique `refund_requests_demo.request_id`.

### Property 2: No stale execution

For every committed execution E and every governance mutation M affecting it, one of two things holds: M is ordered after E, and E's evidence reflects pre-M state; or E evaluated post-M state (R13.14).

**Validates: Requirements 13.1, 13.14, 13.15, 27.16**

Checked by: C-03, C-03a, C-03b, C-04.

### Property 3: Approvals never resurrect

No approval or approval task returns from a terminal status (R27.12, R29.21, R30.14).

**Validates: Requirements 27.12, 29.21, 30.14, 31.2, 31.14**

Checked by: the transition guard function, and I-01 to I-03.

### Property 4: Separation of duties

No approval exists whose approver account equals the Requester account (R12.13).

**Validates: Requirements 12.4, 12.13, 13.2, 23.19**

Checked by: a database trigger, and the replay and isolation tests P-01 to P-04.

### Property 5: Deterministic decisions

Identical inputs give an identical Decision, Findings and primary code (R11.2, R33).

**Validates: Requirements 11.2, 11.14, 33.1, 33.3, 33.6**

Checked by: property test Q-01.

### Property 6: No secret or protected-data leakage

None of the following appears in any response, log, audit event or export outside its authorized path (R17, R34.16):

- credentials, tokens or session references;
- SENSITIVE or RESTRICTED values;
- dataset records on a replay;
- model output anywhere except an authorized Output Release Request that passed its fresh recheck;
- an Operation Receipt anywhere except an authorized matching retry;
- raw Material Parameters in any receipt.

**Validates: Requirements 9.12, 14.8, 17.1, 17.2, 22.2, 32.13, 34.8, 34.16, 34.22**

Checked by: Q-02, B-01, H-02, H-04, H-06, H-10, T-01.

### Property 7: No redispatch

Each hosted request has at most one outbound call, and output retrieval never adds one (R32.4, R32.8, R32.14).

**Validates: Requirements 32.4, 32.5, 32.8, 32.14, 34.12**

Checked by: H-01, K-03, H-05, H-09.

### Property 8: No mislabeling

RESULT_RECORDED and EXECUTED outcomes are never reported as uncertain. FAILED is never used for an ambiguous outcome. An unknown outcome never yields output (R32.6, R32.15, R34.12).

**Validates: Requirements 32.6, 32.7, 32.15, 34.12**

Checked by: H-01, H-02, H-09.

### Property 9: Same stored output on every authorized release

Every successful Output Release Request for a request returns bytes equal to its stored `model_outputs` row. Every release attempt that reaches the server has a durably recorded decision before any output is returned. No release succeeds during maintenance or after a current authorization failure. Only a confirmed Hard Authorization Denial on the first release permanently withholds a result; indeterminate applicability withholds one attempt, and infrastructure or Policy Engine failure changes nothing.

**Validates: Requirements 29.10, 32.10, 32.13, 32.16, 32.18, 32.19, 33.4**

Checked by: H-05, H-06, H-07, H-08, H-11, H-12, H-13, H-14.

### Property 10: Receipt replay without effect

Every matching retry of a committed local write returns either the identical Operation Receipt (when currently authorized) or permitted status metadata only, and never creates another fixture effect.

**Validates: Requirements 14.5, 34.7, 34.22**

Checked by: H-03, H-04.

## Testing Strategy

### 10.1 Decision-to-requirement map

| Design decision | Requirements |
|---|---|
| Server performs every local effect in the same PostgreSQL database | R31.3, R31.6, R14.1, R24.3 to R24.5 |
| L1 shared and exclusive advisory lock plus L2 row lock, fixed order | R13.14, R13.15, R14.6, R27.16 |
| Single T_intake with the idempotency mapping first | R10.10, R31.3, R34.3, R34.4 |
| Keyed digest over canonical parameters | R10.7, R13.3, R34.5, R19 |
| Reservation before dispatch; no transaction across the network; no retries | R32.1 to R32.8 |
| Ambiguous provider errors become OUTCOME_UNKNOWN; definite rejections become FAILED | R32.6, R32.7, glossary "FAILED" |
| Pure policy engine with ordered precedence arrays | R11.2, R11.14, R33 |
| Append-only grants plus trigger | R16.1, R16.2, R16.9 |
| Monitor worker over Findings, partial unique alert index | R18.2 to R18.11, R18.27 |
| Operator CLI only; Quiescence includes stopped processes | R29.5, R29.11, R29.17, R29.22 |
| Configuration apply instead of CRUD editors | R1, R2, R3, R4, R5, R30.2 |
| Requester Session Reference issued server-side; browser JavaScript receives no delegation reference, integration key, MCP token or provider key; HttpOnly `__Host-` cookie, SameSite=Strict, CSRF token plus Origin check | R9.2, R9.9 to R9.12, R17.1, R34.2 |
| READ COMMITTED with every governance read after L1; no shared-to-exclusive upgrade; trigger enforcing exclusive L1 on governance tables | R13.14, R13.15, R16.11 |
| Total lock order O1 to O5, `NOWAIT` and `SKIP LOCKED` for out-of-order acquisitions, bounded timeouts, rollback reported as transient | R13.15, R14.6, R31.9 |
| Material Parameters digest per DES-D1, with full authentication on every retry | Glossary "Material Parameters", R13.3, R34.2, R34.5 |
| Minimal Operation Receipt on authorized matching retries; status only for reads, lookups and hosted intake retries | R14.5, R14.8, R34.7, R34.8, R34.12, R34.16, R34.22 |
| Repeatable Output Release Request served from stored output only, with fresh recheck, durable evidence before response, `no-store`, and no provider call | R32.11, R32.13 to R32.18, R29.10 |
| Conservative provider outcome classification | R32.6 to R32.8 |
| Scoped, expiring, revocable MCP tokens; stdio server without database access | R22.2, R22.3, R17.1 |
| Monitor processed-event table instead of a `seq` cursor | R15.8, R18.27 |
| Risk-downgrade proposal bound to digest and base revision, with an approver different from the proposer | R7.6, R7.7 |
| Release recheck with three distinct outcomes: confirmed denial (first release permanent, later per attempt), indeterminate applicability (per attempt, review routed), infrastructure failure (rollback, no change) | R32.10, R32.13, R32.19, R33.4 |

### 10.2 Deterministic tests

All of these run against a real PostgreSQL 16 in CI, using the fake model provider. Fault injection uses test-only driver and provider wrappers (a deterministic default fake provider lives in `src`; scripted providers, local HTTP servers, `barrier.ts`, `faults.ts`, the clock seam and child-process kills live under `test/`). There are no `NODE_ENV`-activated failpoints in production code (S4 amendment D6, replacing the earlier wording).

| ID | Area | Scenario | Expectation | Criteria |
|---|---|---|---|---|
| C-01 | Concurrency | 20 parallel `/execute` calls on one AUTHORIZED refund | One fixture row, one CONSUMED approval; the others get ACTION_IN_PROGRESS or ACTION_ALREADY_EXECUTED | R14.1, R14.6, R14.9 |
| C-02 | Concurrency | 20 parallel intakes with the same key and parameters (TC-016) | One request; the others resolve to it or get ACTION_IN_PROGRESS | R34.4, R34.9 |
| C-03 | Serialization | Barrier-controlled interleavings of suspension against a commit point, at every step boundary | Either EXECUTED with suspension after it, or DENIED with AGENT_NOT_ACTIVE; never EXECUTED after a suspension it was ordered after | R13.14, R27.16 |
| C-03a | Serialization, governance first | Suspension holds exclusive L1 at a barrier. `/execute` starts and blocks on shared L1. The suspension commits. | The execute's post-lock reads see the suspension: request DENIED with AGENT_NOT_ACTIVE, approval INVALIDATED, no fixture row. This verifies the visibility rule of section 3.2.2. | R13.14, R27.13 |
| C-03b | Serialization, execution first | `/execute` holds shared L1 at a barrier just before commit. The suspension starts and blocks on exclusive L1. The execute commits, then the suspension commits. | Request EXECUTED with approval CONSUMED. The suspension leaves that request and its evidence untouched and affects only other open requests. | R13.14, R27.16 |
| C-03c | Isolation guard | Run C-03a with the execute transaction deliberately at REPEATABLE READ (test-only) | The stale result is reproduced, confirming why READ COMMITTED is mandated. A startup assertion rejects any non-READ COMMITTED governed transaction. | R13.15 |
| C-06 | Deadlock handling | Two raw test transactions lock two request rows in opposite order, outside the protocol | PostgreSQL aborts one with `40P01`. The server maps it to a confirmed transient rollback: request state unchanged, Response-Only Result, and the next explicit attempt succeeds. | R31.9, R16.12 |
| C-07 | Lock timeout | Hold exclusive L1 longer than 2 s; separately, hold an L2 row longer than 5 s during a governance mutation | Execute returns a busy response with nothing changed; the governance mutation is rejected unchanged; no partial writes in either case | R31.9, R16.11 |
| C-08 | Stalled transaction | Leave a governed transaction idle while holding shared L1 | `idle_in_transaction_session_timeout` terminates it after 10 s; its writes roll back; a waiting governance mutation proceeds | R13.15 |
| C-09 | No locks across model call | During a fake provider call, query `pg_locks` for the server backend | No advisory locks and no row locks held; `AsyncLocalStorage` shows no active governed transaction | R32.3 |
| C-10 | Protocol guard | A governance-table write attempted under shared L1 (test-only path) | Rejected by the exclusive-L1 trigger | R13.15 |
| C-04 | Serialization | Rule change and Permission revoke racing an execute | Same property, with APPROVAL_POLICY_CHANGED | R13.14, R30.6 |
| C-05 | Concurrency | Two concurrent APPROVE decisions, and APPROVE racing an invalidation | Exactly one wins; the loser gets APPROVAL_TASK_NOT_PENDING or APPROVAL_INVALIDATED | R12.20, R14.7 |
| K-01 | Crash | Kill the server after the intent insert, before commit | No fixture row, no success evidence, request still AUTHORIZED, retry succeeds once | R31.7, R31.9 |
| K-02 | Crash | Commit succeeds but the response is dropped (TC-015) | Same-key resubmission and lookup by key return ACTION_ALREADY_EXECUTED; one row | R31.8, R34.6, R34.7 |
| K-03 | Crash | Kill after the hosted reservation, before dispatch | The sweeper marks OUTCOME_UNKNOWN; zero provider calls afterwards (TC-021) | R32.7, R32.8 |
| K-04 | Crash | Fake provider delays past the timeout, then returns | OUTCOME_UNKNOWN; late result appended; never released | R32.9 |
| R-01 | Rollback | Fixture constraint violation during the commit point | FAILED in T_close; approval INVALIDATED, not consumed | R31.11 |
| R-02 | Rollback | Deadlock or serialization abort injected | Request stays AUTHORIZED; explicit retry works | R31.9 |
| S-01 | Stale authorization | Permission revoked after approval | Execute gives DENIED; Re-evaluation Record with Findings | R13.1, R30.6 |
| S-02 | Stale authorization | New rule now requires approval for an approved request's scope; also a wildcard `*` match | APPROVAL_POLICY_CHANGED; an unrelated rule leaves it valid; a documentation edit leaves it valid | R30.3 to R30.7 |
| S-03 | Stale authorization | Release recheck after the agent is suspended | OUTPUT_WITHHELD | R32.10, R27.18 |
| S-04 | Stale authorization | Resource version retired after approval | RESOURCE_VERSION_CHANGED | R13.8 |
| I-01 | Invalidation | Suspend agent, category or use case with approvals in each open state | All closed with the correct codes; resume restores nothing | R27.12 to R27.20 |
| I-02 | Invalidation | Business Owner reassigned while a task is pending | Task INVALIDATED; request DENIED | R12.22 |
| I-03 | Invalidation | Applicability evaluation forced to fail | BLOCKED; no release control; clean re-evaluation returns the previous status; expiry while blocked gives EXPIRED | R30.8 to R30.17 |
| P-01 | Replay | Approval for request A presented for request B, consumed and unconsumed | APPROVAL_ALREADY_USED or APPROVAL_REQUEST_MISMATCH; B unchanged | R14.3, R14.4 |
| P-02 | Replay | Same key with a changed amount (TC-017) | IDEMPOTENCY_KEY_CONFLICT; no evaluation | R34.5 |
| P-03 | Isolation | Two requesters or integrations, same key (TC-018) | Independent; lookups don't cross | R34.14, R34.15 |
| P-04 | Session | Session refreshed between submission and retry (TC-019) | Resolves to the original | R34.2 |
| P-05 | Read replay | Completed read retried or looked up (TC-020) | No records in the response | R14.8, R34.8 |
| P-06 | Generation | Old-generation request, lookup or session after reset (TC-022) | ENVIRONMENT_GENERATION_MISMATCH | R34.19 |
| A-01 | Audit failure | Revoke INSERT on the audit table during intake | No request, no effect, response-only error | R10.12, R16.5 |
| A-02 | Audit failure | Audit insert fails during a governance mutation | Mutation rejected, state unchanged | R16.11 |
| A-03 | Audit failure | Mapping storage unavailable (TC-023) | Response-only rejection | R34.13 |
| A-04 | Audit controls | `UPDATE`, `DELETE` or `TRUNCATE` on audit rows as the app role | Error; attempt recorded | R16.1, R16.2 |
| Q-01 | Precedence | Property test: random requests matching several deny rules | Primary code equals the first in R33 order; all Findings recorded; deterministic | R11.2, R33 |
| Q-02 | Redaction | Property test: SENSITIVE and RESTRICTED values seeded in fixtures | Never appear in audit events, logs, DTOs, exports or MCP | R17 |
| M-01 | Monitoring | Boundary cases from notes 9.4 (2 or 3 denials, 200 or 201 records, 19 or 20 drafts, 5 or 6 of 20 failing, a draft failing two rules) | Alerts exactly at the defaults; grouping; config version and observed value stored | R18 |
| O-01 | Operations | Reset with an in-flight hosted call and running processes | Drain timeout leads to abort and MAINTENANCE; exit restarts nothing | R29.16 to R29.21 |
| O-02 | Operations | Export failure, explicit skip, cancel after start | Abort, skip and abort respectively | R29.23, R29.24 |
| O-03 | Operations | Route table scan | No reset, maintenance or audit-mutation routes; MCP tools are GET-only | R29.5, R22.2 |
| U-01 | UI | Playwright: R23 flow and R28 flow with the fake provider; axe-core checks; keyboard-only runs | All pass | R20, R21, R23, R28 |
| B-01 | Browser identity | Inspect the session cookie flags and the SPA bundle, then crawl all browser-visible responses for secret patterns | `__Host-` prefix, HttpOnly, Secure, SameSite=Strict; no integration key, Requester Session Reference, MCP token or provider key reachable from JavaScript | R9.2, R9.9, R17.1 |
| B-02 | CSRF | State-changing request with a missing or wrong `X-CSRF-Token`, a foreign `Origin`, or a non-JSON content type | Rejected; nothing changed | R9.10 |
| K-05 | Crash | Kill the server after the provider answered, before the result is recorded (S4 addition) | DISPATCHED, then OUTCOME_UNKNOWN through the sweeper; no output; exactly one provider call ever | R32.7, R32.8 |
| H-15 | Reservation race | 20 parallel same-key ALLOW intakes, and 20 parallel `/execute` on one AUTHORIZED hosted request (S4 addition) | One reservation, one consumed approval and one provider call | R32.1, R32.2, R32.4 |
| H-16 | Concurrent first release | Two concurrent first releases, one failing, an audit failure, and a release racing a suspension (S4 addition) | One status transition, per-attempt evidence, the same bytes; a failed attempt leaves no event; a denial that commits first is permanent for the first release | R32.10, R32.13, R32.16, R32.19 |
| H-17 | Uncertain reservation | The reservation COMMIT is uncertain on intake and on `/execute`, committed or still unresolved (S4 addition) | Status only; no provider call by any path; the sweeper resolves it | R32.1, R32.8, R31.8 |
| H-01 | Adapter classification | Table-driven fake responses: 2xx valid, 2xx malformed, provider-format 4xx, proxy 4xx, 408, 409, 429, 5xx, 3xx, truncated body, connect, DNS and TLS errors, abort at timeout | Each maps to the class in section 6.1; exactly one outbound call; no redispatch | R32.4 to R32.8 |
| H-02 | Retry contract | Matching retries on: an EXECUTED write, an EXECUTED read, RESULT_RECORDED, EXECUTED hosted, OUTCOME_UNKNOWN, and an expired Requester Session Reference | Receipt only for the write; status only otherwise; `completed_pending_release` is never labeled uncertain; an expired reference never resolves to the original | R34.6 to R34.12, R34.17 |
| H-03 | Receipt replay (test 1) | A refund commits; the same key and parameters are resubmitted twice, and `/execute` is called again | Each response carries the identical Operation Receipt (byte-equal JSON) with only the permitted fields; `refund_requests_demo` still has one row; no new Execution Evidence; `Cache-Control: no-store` | R14.1, R14.5, R34.7, R32.18 |
| H-04 | Receipt after revocation (test 2) | The agent's write Permission is revoked, or the agent suspended, after commit; then a matching retry | ACTION_ALREADY_EXECUTED with permitted status metadata only; no receipt, target identifier or parameters; no new effect | R34.22, R11.12 |
| H-05 | Lost output response (test 3) | The release response is dropped after commit; the caller then calls `/release` twice more | Each call returns output byte-equal to `model_outputs` (same SHA-256); the fake provider's call count stays at 1; each call has its own Re-evaluation Record and release-attempt audit event | R32.11, R32.13, R32.14, R32.16 |
| H-06 | Release after revocation or suspension (test 4) | After a successful release, revoke the Permission (and separately suspend the agent), then call `/release` | Output withheld for that attempt with the primary code; status stays EXECUTED; no output bytes in the response | R32.13, R33.4 |
| H-07 | Release during maintenance (test 5) | `reset start`, then `/release` | ENVIRONMENT_RESET_IN_PROGRESS, no output; after `maintenance exit`, nothing is released until an explicit `/release` call | R29.10, R29.21, R32.11 |
| H-08 | Release evidence (test 6) | Release attempts that are released, withheld, unavailable, unauthenticated, during maintenance, and with an injected audit-insert failure | Every attempt that reaches the server has an audit event when the store is writable. With the audit insert failing, no output is returned. No event claims client receipt. | R32.16, R32.17, R15.13 |
| H-09 | Unknown outcome (test 7) | A hosted request becomes OUTCOME_UNKNOWN, then a late provider result arrives; the caller retries intake and calls `/release` | Intake retry: `outcome_unknown`, no dispatch. `/release`: status only, no output. The late result stays in `late_results`. Provider call count unchanged. | R32.8, R32.9, R32.15, R34.12 |
| H-11 | First release, confirmed denial | The agent is suspended after RESULT_RECORDED; the first `/release` is called; the agent is then resumed; `/release` is called again | First call: OUTPUT_WITHHELD with AGENT_NOT_ACTIVE, no output. Second call after resume: still OUTPUT_WITHHELD, no output (permanent). | R32.10, R33.4 |
| H-12 | Later release, denial affects one attempt | Release succeeds; the Permission is revoked; `/release`; the Permission is restored; `/release` | Revoked: withheld for that attempt, status stays EXECUTED. Restored: the same stored bytes (same SHA-256). | R32.13, R33.4 |
| H-13 | Infrastructure failure at first release | Inject a lock timeout, a deadlock, a policy-engine exception and an audit-insert failure, one at a time, on the first `/release` | Response-Only Result each time; status stays RESULT_RECORDED; no output; no OUTPUT_WITHHELD; a later authorized release succeeds | R32.16, R32.19, C-06 handling |
| H-14 | Undetermined applicability at release | Force applicability evaluation to be undeterminable on the first `/release`, then on a later one after the fault is cleared | First: `POLICY_APPLICABILITY_UNKNOWN`, no output, status stays RESULT_RECORDED, finding recorded and review event present (when audit writable). Later: complete recheck; output released. No provider call; no status change in between. With a confirmed denial present as well, the result is the confirmed denial (OUTPUT_WITHHELD). | R32.10, R33.4 |
| H-10 | Dataset-read retry (test 8) | A completed `support_tickets_demo` read is retried with the same key, looked up by key, and retried through `/execute` | Status and outcome reference only, with no records, in every case; no release endpoint exists for reads | R14.8, R34.8 |
| T-01 | MCP tokens | Expired, revoked, wrong-scope and deactivated-account tokens; logs inspected | All rejected; per-call role check enforced; no raw token in logs; `apps/mcp` dependency tree contains no database driver | R22.2, R22.3, R17.1 |
| M-02 | Monitor and D5 ordering | Two concurrent transactions commit in the opposite order to their `seq` values | Both events are processed exactly once; no alert is missed or duplicated | R15.8, R18.10 |
| M-03 | Monitoring configuration and Alerts (S5 addition) | Administrator-only versioned edit with stale-base, validation and no-change refusals; Alert status by a Reviewer or Administrator only, evidence preserved, closed is final; owner attribution (unassigned shown, never invented); a recommendation never suspends; "not evaluated" for an unreadable input, a stale monitor and an invalid configuration | No governance state moves; every refusal is recorded; the original Alert record is immutable in the database | R18.10 to R18.15, R27.8 |
| M-04 | Drafts, drift and usage facts (S5 addition) | 5 and 6 failing of 20, 19 drafts, rolled-out drafts, a draft failing two rules, the list version stored with each check, one model invocation per hosted call, one tool invocation per local attempt (committed or rolled back), no repricing after an edit | Exact boundaries; versions stored; history never rewritten | R18.7 to R18.9, R18.20, R18.28 |
| V-02 | Visibility (S5 addition; **V-02.visibility, the test**, which is not the V-02 verification exception) | A second use case, owner, agent, dataset, request, denial and Alert; every kind of viewer; lists, totals, pages, single reads and the MCP tools | One definition: counts equal the database ground truth; the other use case is the same 404 as a missing object | D6, R22.3 |
| M-05 | Durable invocation starts (S5 repair, planning addition) | T_close that cannot be written; a retry after a transient failure; replays, status reads, approval waits and repeated scans; a start that cannot be recorded; an unreadable configuration; a configuration edit between BEGIN and the lock, local and hosted; hosted start and DISPATCHED row; fixture rows without a start | One start per attempt, priced under the version committed when the lock was granted, terminal rows reference it, nothing counted twice, nothing run without a start | D3 |
| V-03 | Output surfaces (S5 addition) | A sentinel inside stored drafts; every new read surface as every viewer; the stored-output tables made unreadable to the application role; the same under the view role | The sentinel appears nowhere; the database refuses the view role those tables and every credential column | D8, R17.1 |
| T-02 | Operator CLI for MCP tokens (S5 addition) | `mcp-token issue`, `list`, `revoke` as a real process | The token is on stdout once and alone; list never shows it or its hash | R22.3, R17.1 |
| G-01 | Risk downgrade | Proposal approved by the proposer; base revision moved; tampered digest; expired proposal; valid approval | APPROVER_NOT_ELIGIBLE, STALE, rejected, EXPIRED, and applied respectively, each in one exclusive-L1 transaction | R7.6, R7.7 |

### 10.3 Live-model demonstrations

The live model is used only in manual demonstration runs (the video and the public demo). It is **not** part of pass or fail criteria, because its output is non-deterministic. Live runs record the provider latency and outcome class for EVALUATION.md, but no correctness claims are based on them.

### 10.4 Performance (R26)

- **Workload definition:** five concurrent synthetic agents mixing reads, denials and refund intake, at 10 requests per second for 60 s, against the fake model provider, on the deployment host size.
- **Measurements:** p50, p95 and p99 of server-side policy evaluation time (histogram around `evaluate()` plus intake transaction time, excluding provider latency); dashboard and timeline load time measured with Playwright tracing.
- **Targets (not results):** evaluation p95 under 500 ms; dashboard and timeline under 2 s.
- **Reporting:** results go in `docs/EVALUATION.md` as measured, with the host size stated. Nothing is claimed before measurement (R26.4).

---

## Delivery Slices (section 11)

Each slice is end-to-end and demoable. Later slices don't change earlier guarantees.

| Slice | Contents | Exit check |
|---|---|---|
| **S1: smallest vertical slice** | Schema, migrations, append-only audit role and trigger, seed CLI, human login, integration key, Requester Session Reference, `system_state` with generation, T_intake with the idempotency mapping, policy engine for registration, lifecycle, purpose and permission checks, same-call ALLOW read of `support_tickets_demo`, DENY for `hr_records_demo`, timeline list view | Read ALLOW and HR DENY visible in the timeline; C-02, P-02, P-05, A-01, A-04, Q-01, B-01 and B-02 pass |
| S2: refund approval | Approval tasks, T_decide, requester and approver separation, `/execute` commit point with L1 and L2, T_close, status and key lookups, evidence export | R23 steps 4 to 7 work; C-01, C-05, C-06, C-07, K-01, K-02, R-01, R-02, P-01, P-03, P-04, H-03, H-04, H-10 and the write-receipt cases of H-02 pass |
| S3: governance changes | T_govern for suspension, lifecycle, owners, Permission revoke, configuration apply with Rule Applicability, blocked review, expiry sweeper, Suspension Requests | C-03, C-03a, C-03b, C-03c, C-04, C-08, C-10, S-01, S-02, S-04, I-01 to I-03, A-02 and G-01 pass |
| S4: hosted drafting and outbox | Model adapter (fake and live), reservation, sweeper, release recheck, `model_outputs`, draft checks, outbox scenario | K-03, K-04, S-03, H-01, C-09, H-05, H-06, H-08, H-09, the hosted cases of H-02, and the R28 flow pass |
| S5: monitoring, MCP, presentation | Monitor worker, alerts UI, MCP read-only tools and tokens, Limitations view, theme, accessibility | M-01, M-02, O-03, T-01 and U-01 pass |
| S6: operations and delivery | Reset and maintenance CLI, Quiescence, heartbeats, generation rotation, performance runs, deployment, docs | O-01, O-02, P-06, A-03 and H-07 pass; EVALUATION.md has measured numbers |

**Outside the MVP** (unchanged from the requirements' future and excluded list): automated retention, automatic discovery, SSO and multi-tenancy, automatic suspension or remediation, statistical or model-based detection, storage protection beyond application controls, real payment, messaging or deployment connectors, per-type inventory editors, horizontal scaling, and provider idempotency-key retries.

---

## Requirement issues found during design (section 12)

Each item cites the exact criterion. Three requirement changes were applied, all approved and recorded in `docs/implementation-notes.md`: DES-D1 in section 12.8, DES-M1 and DES-M2 in section 12.9.

### 12.1 Resolved in the design-review passes

| # | Criterion | Resolution | Where |
|---|---|---|---|
| D1 | Glossary "Material Parameters"; R13.3, R34.2, R34.5; TC-019 | **Applied.** Immutable business parameters plus the stable, resolved authorization context. Credentials, tokens, session references, client timestamps, Correlation IDs, the Idempotency Key and retry-variant transport metadata are excluded from the digest but still validated on every submission. | Requirements glossary; sections 2.1 and 5.2 |
| D2 | R32.6 to R32.8 | Definite provider rejection is distinguished from ambiguous gateway and transport failure; conservative UNKNOWN; no redispatch | Section 6.1 |
| D3 | R29.11, R29.17 to R29.22 | Downtime accepted; restricted MAINTENANCE posture, inspection, explicit recovery | Sections 8.3 and 8.6 |
| D4 | R22.2, R22.3, R17.1 | Scoped, expiring, revocable MCP tokens; per-call authorization; no raw-token logging; no database access from MCP | Sections 1.4, 2.6 and 8.2 |
| D5 | R15.8 | Allocation, per-request and global commit order kept distinct; no gap-free claim | Sections 7.1 and 7.4 |
| D6 | R7.6, R7.7 | Proposal bound to the change digest and base revision; proposer can't approve; recheck before apply | Section 4.7 |
| Concurrency | R13.14, R13.15, R31.9, R32.3 | Full lock and snapshot protocol with a bounded deadlock guarantee | Section 3.2 |
| Browser identity | R9.2, R9.9, R9.10, R17.1 | The browser holds its HttpOnly session cookie and a CSRF token. JavaScript can't read the cookie and receives no integration, requester-delegation, MCP or provider credentials. | Sections 2.1 and 2.5 |
| **M1** | R14.5, R34.7, new R34.22; glossary "Operation Receipt" | **Applied (option a).** Matching retries of a committed local write return the minimal redacted Operation Receipt, re-authorized on every retry; if no longer authorized, status metadata only; never another effect | Section 5.4; tests H-03 and H-04 |
| **M2** | R32.11, new R32.13 to R32.18, R34.12; glossary "Output Release Request" | **Applied.** Hosted intake retries and lookups stay status-only. The Output Release Request may return the same stored output repeatedly while it exists, each time with a fresh recheck, durable evidence before response, `no-store`, and no provider call. Maintenance or a current authorization failure withholds output. Unknown outcomes never produce output. No client-receipt claim. | Section 3.7; tests H-05 to H-09 |

### 12.2 Retry contract compared with R34 and R32

| Behavior | Requirement | Design | Status |
|---|---|---|---|
| Completed dataset read: retry, lookup, execute | R14.8, R34.8 | Status and outcome reference only; no release endpoint for reads | Matches (H-10) |
| Completed local write: matching retry | R14.5, R34.7, R34.22 | Minimal receipt if currently authorized, otherwise status metadata; no effect | Matches (H-03, H-04) |
| Hosted: intake retry and lookups | R34.12, R34.14 to R34.16 | Status only; known results labeled `completed_pending_release` or `released` | Matches (H-02) |
| Hosted: output retrieval | R32.11, R32.13 to R32.18 | Repeatable stored-output release with fresh recheck; no inference | Matches (H-05 to H-09) |

### 12.3 Remaining blockers

No blocking contradiction was found. Three notes:

- **Receipts come only from retries.** Lookups never return a receipt (R34.16). A caller that lost the response and wants the receipt must resubmit with the same key and parameters, which is the R34.7 path. This follows R34.7 and R34.16 as written.
- **Intentional asymmetry (approved; documented and tested).**
  - A *confirmed* Hard Authorization Denial on the *first* release of a RESULT_RECORDED request makes it OUTPUT_WITHHELD, which is terminal, so that result stays withheld even if authorization later returns (R32.10). Test H-11.
  - A denial on a *later* release of an EXECUTED request withholds only that attempt (R32.13). Test H-12.
  - *Indeterminate* applicability withholds only the current attempt on either path, returns POLICY_APPLICABILITY_UNKNOWN, leaves the status unchanged, and routes the finding for review (R33.4). Test H-14. This resolves planning blocker B1 (option a, recorded as DES-B1).
  - Infrastructure, Policy Engine and audit-write failures never change the committed result state (R32.19). Test H-13.
- **Nothing has been executed.** All tests in section 10.2 are planned only. No code exists yet, so no runtime test has run.

---
## S4 amendments (explicitly approved at the S4 preflight; recorded before implementation)
These are narrow amendments. Nothing else in sections 3.5 to 3.7, 4.1, 6 or 10 changes.
1. **Hosted classification (D1).** A server-owned, typed operation registry, keyed by the registered Tool name and operation, sits beside the local operation registry. `draft_response_tool` (WRITE) is HOSTED with handler DRAFT_REPLY. `publish_message_tool` (EXTERNAL_COMMUNICATION) and `refund_request_tool` (FINANCIAL) are LOCAL_WRITE. `action_class` is derived from the registry, never from the caller (the body schema is strict and has no such field), and an unsupported Tool or operation combination is rejected before any reservation as a Response-Only `unsupported_operation`. No governance column and no configurable dispatch mechanism exist.
2. **Drafting input, summary, publishing (D2).** The typed drafting payload is `ticket_id`, `ticket_subject` and `ticket_summary` (the only synthetic ticket fields the provider may see, obtained by the agent through the governed read path, never by a server-side fixture read) and bounded `instructions`. Fixed instructions and untrusted input are separate messages, and the template is versioned (`draft-v1`). All of it is immutable Material Parameters. The redacted summary (R15.7) is structured metadata only: operation, outcome class, output length, output SHA-256, and draft-check version and results. No prompt text, output text or raw provider error body is audited. Publishing sends the draft text obtained through a successful authorized release as the `message` parameter plus a fixed `destination`; both are Material Parameters bound by the approval digest, and changed content needs a new request and approval. **Schema amendment:** the per-value cap of `params` is 256 characters; `message` alone may be up to 2,000 (per-key limit table in `@pgg/core`). Nothing else is broadened.
3. **Retirement and release (D3), amending R33.4.** The originating Integration being RETIRED is a confirmed release denial (Reason Code INTEGRATION_RETIRED), checked first and independently of deriving the Agent, on the agent path and on the Requester's own UI path. The existing first-versus-later behavior applies (first release: permanently OUTPUT_WITHHELD; later: that attempt only). The agent path still fails first with the generic 401 when its credential or integration is invalid. Credential revocation alone is not retirement and does not block the Requester's separately authorized UI path. Indeterminate and infrastructure outcomes are unchanged (B1). Integration retirement now also closes pre-dispatch hosted requests (AWAITING_APPROVAL, AUTHORIZED, BLOCKED_PENDING_REVIEW) with INTEGRATION_RETIRED; DISPATCHED, RESULT_RECORDED and completed requests are untouched. **Definition used for "applicability cannot be determined" at release:** the request's stored Rule Scope values are unreadable (the same notion as S3 blocking).
4. **Uncertain reservation commit (D4).** Only the original handler, after an unambiguously acknowledged reservation COMMIT, makes the one provider call. After an uncertain COMMIT, even if reconciliation finds the reservation, nothing dispatches; the committed status is returned and the dispatch sweeper resolves it.
5. **Result recording (D5).** Recording the result (never the provider call) is retried a small finite number of times (3 attempts), keyed by the durable dispatch attempt ID and idempotent. After an ambiguous result COMMIT, durable evidence is read before another write. A result whose first write actually committed is not "late". If the sweeper won, OUTCOME_UNKNOWN stays and only sanitized late-result metadata is written. If recording stays unavailable the request is left DISPATCHED for the sweeper.
6. **Attempt history (D6).** `execution_attempts` stays append-only. The dispatch row (`kind HOSTED`, outcome DISPATCHED) carries the durable dispatch attempt ID; each terminal outcome (SUCCEEDED, PROVIDER_FAILED, UNKNOWN) is a new row that references it through `dispatch_attempt_id` (composite foreign key with `request_id`). Unique indexes: one dispatch row per request, one terminal outcome per dispatch attempt. `late_results` is unique per dispatch attempt.
7. **Test seams (D6), replacing the stale text of section 10.2.** "Fault injection uses named hook points that are active only when NODE_ENV=test" is replaced by: a deterministic default fake provider lives in `src`; scripted providers, local HTTP servers, driver wrappers (`barrier.ts`, `faults.ts`), the clock seam and child-process kills live in tests only. There are no NODE_ENV-activated failpoints. Provider choice and endpoint come from server configuration, never from request input.
8. **Agent timeout (D7).** The agent keeps its shorter timeout and reports an unconfirmed or in-progress outcome, then polls with the original identity. An HTTP abort never triggers a replacement request or provider retry.
9. **Seed (D9).** Permissions for the draft and publish tools, and an explicit REQUIRE_APPROVAL rule for EXTERNAL_COMMUNICATION (R7.5), approved by the Business Owner. Applied to disposable and test databases only.
10. **Task 20** (live demonstration) is optional and excluded from checkpoint 21 dependencies. It is not implemented and no external call is authorized.

---
## S5 amendments (explicitly approved at the S5 preflight; recorded before implementation)
These are narrow amendments. Nothing else changes. Section references are to the sections above. Where this section and an earlier row disagree, this section wins for S5.
1. **MCP tools (D1).** Exactly six tools, with validated, bounded inputs: `list_agents`, `get_agent_scope`, `get_pending_approvals`, `get_request_audit_timeline`, `list_alerts_and_violations`, `explain_decision`. Their scopes are `read:agents`, `read:scope`, `read:approvals`, `read:audit`, `read:alerts` (also used by `list_alerts_and_violations`) and `read:explain`. `apps/mcp` is an HTTP-only client: no database, provider or `@pgg/server` dependency. It reads `PGG_API_URL` and `PGG_MCP_TOKEN` from its environment, never prints the token, accepts only an `http(s)` API origin, and sends the token only to that origin: redirects are not followed (a redirect is an error, the credential is not forwarded).
2. **Recorded policy denials (D2).** The MVP display of "policy violations" is the list **Recorded policy denials**: DENY Decisions and denied Re-evaluation Records with Reason Code, plain-language explanation, source IDs and timestamps. It is derived from `decisions`, is distinct from Alerts, and says that a recorded denial is a decision under configured policy and not a determination of legal or regulatory violation. It excludes raw parameters, model output and findings the caller may not see.
3. **Synthetic costs and counting (D3), amending section 7.4 MON-COST and the Data Models row.** Monitoring configuration holds `costs.model_invocation = 1.00` and `costs.tool_invocation = 1.00` (simulation units, never money). One durable invocation-start fact is counted per execution ATTEMPT (S5 repair, migration `0009_usage_starts`): a local attempt records a `usage_starts` row in its own short transaction T_start before the commit point, and a hosted attempt records one in the reservation transaction beside the `DISPATCHED` row. The start row's ID is the attempt's ID, so the terminal `execution_attempts` row (`COMMITTED`, `ROLLED_BACK`, `DISPATCHED`) references the same start through `start_id` and is never a second fact. Terminal hosted outcome rows, approvals, replays, status reads, receipt retrievals and approval waits are not facts. A dataset read is not a tool call. A hosted drafting call is one model invocation and is not also a tool invocation. A retry after a transient commit-point or T_close failure is a separate attempt with its own start. The units and the configuration version are read inside the same transaction that records the start, under the shared governance lock (a configuration edit takes the exclusive lock), and are stored on the start; the monitor copies each start into the append-only `usage_facts` table. Pricing by timestamp lookup is only the legacy fallback for attempt rows that have no start (rows written before 0009 and test fixtures). If the start cannot be durably recorded and priced (including an unreadable monitoring configuration), the attempt does not run and nothing is counted (fail closed; a local attempt answers 503 `start_not_recorded`). R18.6 (usage count) counts every fact (model or tool); R18.7 (cost) sums units over the current UTC day. **Counting rules (approved):** an attempt whose T_start committed while the request was AUTHORIZED is counted once even if its request was settled before its commit transaction (a suspension, a concurrent attempt), and then has no terminal row; an unconfirmed T_start COMMIT that later proves to exist is counted once (a bounded uncertainty of at most one start per uncertain commit, not exercised by any test); attempt rows without a start (written before 0009, and fixtures) are legacy data counted once through a fallback priced by timestamp, which is not the current rule; a HOSTED request that fails revalidation at execute never reached a reservation or a provider call, so the LOCAL `ROLLED_BACK` row `T_close` writes for it is NOT a fact and carries no cost (the fallback counts a LOCAL row only when its request is a LOCAL_WRITE).
4. **Monitoring edits (D4).** An Administrator-only route `POST /api/v1/monitoring/config` and a small form change thresholds, synthetic costs, draft length bounds and the prohibited-phrase list. It uses the session, CSRF and Origin rules, exclusive L1 (the same `runGovernance`), one new version per changed thing (`monitoring_config_versions`, `phrase_lists`; both append-only and exclusive-lock tables), validation, a stale-base check and an atomic audit event. A configuration edit never changes a Decision, an Approval or a Permission and invalidates nothing. Existing alerts keep the configuration version they recorded; new facts and evidence record the version in effect.
5. **Alert owner, severity, recommended action (D5), amending the Data Models row.** `alerts` also stores `severity`, `window_seconds`, `threshold`, `config_version` (at creation), `last_config_version`, `first_observed_value`, `observed_value`, `owner_role`, `owner_account_id` (NULL means unassigned, shown as such), `use_case_id`, `recommended_action`, `first_seen_at`, `last_seen_at` and `evidence_count`. The owner role comes from a deterministic default mapping resolved from the affected use case at creation: MON-REPEATED-DENIAL, MON-UNAPPROVED-TOOL and MON-OUT-OF-SCOPE-DATA to the Security Owner; MON-DATA-VOLUME, MON-TOOL-USAGE, MON-COST and MON-OUTPUT-DRIFT to the Business Owner. Severity and the recommended action kind (`REVIEW` or `SUSPEND_AGENT`) are part of the versioned check configuration. Approved severities are as in R18; the implementation defaults are: MON-UNAPPROVED-TOOL and MON-OUT-OF-SCOPE-DATA recommend `SUSPEND_AGENT`, the others `REVIEW`. **R27.8** is delivered in 22.2: the owner sees the recommendation with a control that calls the existing S3 paths (`POST /governance/suspensions` for an Administrator or Security Owner, `POST /governance/suspension-requests` for a Business, Data or Legal Owner). An alert never suspends anything. Reviewer and Auditor visibility grants no mutation authority.
6. **Read authorization (D6).** Any authenticated user may open a role-filtered dashboard and the Limitations view. Visibility is computed once, in one module, and used by every list, count, search, total and object read: Administrator, Reviewer and Auditor see all objects (findings only where R11.13 allows); a use-case owner sees only the use cases they are assigned to and what is linked to them; a plain Requester sees only their own requests and summaries and no inventory objects. The MCP effective access is the intersection of token scopes, the account's current roles and this object-level visibility, checked on every call (expiry, revocation, active status). Active checking is enforcement at the server, not physical revocation of a string the holder still has. A token's hash and any hash prefix are never returned by a read DTO.
7. **Monitoring sources and windows (D7), amending section 7.4.** Ingestion and evaluation are separate. Every scan (5 s) ingests facts newer than `since = min(now - 5 min, last_scan_at - 5 min)`, clipped to the last 24 hours, so scans overlap and a restart resumes from the stored `last_scan_at`; a gap longer than 24 hours is recorded and shown as not evaluated for that period. `monitor_processed(source_type, source_id)` (composite primary key; the design's single `event_id` column is widened because decisions, attempts and audit events are different id spaces) makes each fact count once, inserted in the same transaction as the alert change, so overlapping scans and several worker instances neither miss nor duplicate. Rolling windows (10 min, 60 min, UTC day, last 20 drafts) are evaluated from the source tables by time, never from the ingestion window and never by `seq`. Windows are half-open `(end - W, end]`. `MON-DATA-VOLUME` sums `record_count` from the authoritative `EXECUTION_COMMITTED` audit event of a LOCAL_READ (one per request; a status-only retry writes none). A check whose inputs cannot be read, or whose scan has not completed recently, is shown as **not evaluated** with a reason, never as zero or passed. Alert deduplication: one open alert per `(check_id, agent_id, resource_id, operation)`; a later match updates `observed_value`, `last_seen_at`, `last_config_version` and attaches new evidence (`alert_evidence`, unique per source); a RESOLVED or FALSE_POSITIVE alert is final and a new match opens a new alert. `MON-OUTPUT-CHECK` records a failing draft (R18.8) and raises no alert by itself; `MON-OUTPUT-DRIFT` uses it.
8. **Phrase list in T_result (D8).** The active `phrase_lists` version and the active draft length bounds are read inside T_result (shared L1, no new lock) and the result is stored with the exact phrase-list version identifier (`demo-phrases-v<N>`) and `check_config_version` in `draft_checks`. Edits create new versions; earlier checks and alerts are never rewritten. No provider call and no wider output access: the monitor reads `draft_checks` only, never `model_outputs`, and never scans output text.
9. **Theme and accessibility (D9).** Themed labels are heading text only, always shown with the plain term: Watchtower (Monitoring), Coven registry (Agent detail), Circle of reach (Scope), Threshold (Approval queue), Black ledger (Request timeline). Control boundaries, focus, keyboard coverage (including select, textarea and summary) and focus on route change are fixed without redesign. Automated axe results do not replace the manual keyboard and theme checks, which are reported as NOT RUN unless performed.
10. **EX-1 and R7.8.** The inventory shows "Owner not recorded" and "Version not recorded" for the legacy seeded integration, and the Limitations view adds a data-derived notice while such a row exists. This does not resolve EX-1, which still blocks the final submission. The remaining R7.8 labels are added to the new views and DTOs.
11. **Dependencies and migrations.** `@modelcontextprotocol/sdk` (runtime, `apps/mcp` only) and `@axe-core/playwright` (dev). Migrations `0007_monitoring` and `0008_mcp_tokens`, applied to disposable and test databases only. Plaintext MCP tokens exist only on the operator's terminal output.
12. **Implementation record (added while implementing; same decisions, concrete shape).** Migration `0007_monitoring` adds `monitoring_config_versions` and `phrase_lists` (append-only, exclusive-L1 tables, version 1 inserted by the migration with the demonstration defaults), `alerts` (partial unique open-alert index; immutable original record and a final closed state, both enforced by trigger), `alert_evidence` (unique per `(alert_id, source_type, source_id)`), `monitor_processed` (composite key), `usage_facts` (one priced fact per execution attempt), `monitor_state` (last completed scan, recorded gap) and `monitor_check_status` (evaluated or not, with a stable reason code), the column `draft_checks.check_config_version`, and the NOLOGIN role `pgg_view` (see amendment 6): `SET LOCAL ROLE pgg_view` is how the monitor, the views, the audit search and the read API run, and the role has no privilege on the stored model output, credentials, sessions, requester references, Material Parameters or request digests. Migration `0008_mcp_tokens` adds `mcp_tokens` (hash only; lifetime at most 30 days by constraint; revocable once; never deleted). New routes: `GET /api/v1/{dashboard,limitations,monitoring,alerts,audit,denials,agents/:id,agents/:id/scope,assets/:kind/:id}`, `POST /api/v1/alerts/:id/status` (Reviewer, Administrator), `POST /api/v1/monitoring/config` (Administrator) and `GET /api/v1/read/{agents,agents/:id/scope,approvals/pending,requests/:id/audit,alerts,decisions/:id/explanation}` (token authenticated, GET only). The existing `/requests`, `/requests/:id/timeline` and `/outbox` use the same visibility definition as the new reads. The monitor is started by the production bootstrap beside the two sweepers and stopped on shutdown. Test seams: a route recorder (`app.registeredRoutes()`) for O-03, and an injected server clock for scans. Test times are in a per-file virtual year, because append-only facts from one file remain for the rest of the run.
13. **S5 repair of D3 and the price boundary (after the acceptance-gap review; migration `0009_usage_starts`).** `usage_starts` (`start_id` = the attempt's ID, `request_id`, `agent_id`, `kind` MODEL or TOOL, `units`, `config_version` referencing `monitoring_config_versions`, `started_at`) is append-only; `pgg_app` appends and reads, `pgg_view` reads. `execution_attempts.start_id` is nullable, references the start and must equal the attempt's own ID. `usage_facts` no longer requires an attempt row. **T_start:** shared L1, then the request row under NOWAIT; only an AUTHORIZED LOCAL_WRITE request of this integration and requester in the current generation starts; the start and its price are written together; a failure answers 503 (`start_not_recorded`, or `governance_change_in_progress` / 409 `ACTION_IN_PROGRESS` as before) and nothing runs. An unconfirmed COMMIT is probed by the attempt's ID: found means the attempt proceeds, not found means it does not. The commit transaction refuses a local attempt that has no start. **Governance consistency:** an execute is now two shared-lock transactions (T_start, then the commit point), so a governance mutation can serialize between them; the commit point sees it (the C-03 pause test now aims at the commit-point transaction with `skip: 1`, and a new test pauses T_start). **Hosted:** `insertReservation` prices and records the start before the `DISPATCHED` row, in the same transaction (intake and T_reserve). **Monitor:** facts are copied from starts; an attempt row is a fact only when no start exists for that attempt. **MON-OUTPUT-CHECK** (the eighth check) is evaluated at write time inside T_result; its monitor status row is set by the same scan phase as MON-OUTPUT-DRIFT and therefore reports whether the scan could read `draft_checks`, not whether the write-time check ran. **Read API:** five of the six read routes run under `pgg_view`; `/approvals/pending` and token authentication run on the application connection (`listApprovalTasks`, the function behind the UI queue, which returns no digest or parameters); `pgg_view` has no access to `approvals`.

### S6 amendments (approved at the S6 preflight; recorded before implementation)
1. **Teardown credential and target (amends 8.2 and 8.4).** `reset teardown` uses the database-owner credential (`pgg_owner`, `PGG_OWNER_PASSWORD`), never `pgg_operator`, which gains no destructive privilege. It drops and recreates the `pgg` SCHEMA (not the database) in one transaction under exclusive L1, after re-verifying Quiescence inside that transaction, then migrates and seeds. It targets only an allow-listed disposable database: the built-in allow-list is `pgg_reset_check`, extendable only by the host environment variable `PGG_RESET_ALLOWED_DATABASES`; `pgg_dev`, `pgg_test`, `pgg_e2e`, `postgres`, `template0` and `template1` are refused even if listed. The operator must also pass `--confirm-database <exact name>`.
2. **Generation and digest key (amends 8.2 `reset teardown`).** A new generation UUID is created; `DIGEST_KEY_ID` stays `dk-1` (intake rejects a changed key ID). No key rotation is implemented.
3. **Heartbeats (amends 8.3 condition 4).** Only the server writes `process_heartbeats` (`process` is constrained to `server`). The agent writes none and no route is added for it; it holds no database access and cannot change governed state once the server is stopped, so the operator stops it as a documented step.
4. **Active lease (amends 8.3 condition 3).** A lease is active while `released_at IS NULL`. There is no 20-second lease TTL and no lease heartbeat refresh. A lease left unreleased by a stopped server is cleared by restarting the server in MAINTENANCE (its dispatch sweeper runs) and stopping it again. The CLI marks nothing OUTCOME_UNKNOWN itself, so the operator role gains no write privilege on requests or attempts; the export labels every DISPATCHED request as an unrecorded outcome.
5. **One admission function (amends 8.1).** `admission(mode, operation)` in `@pgg/core` is the only place that says what MAINTENANCE allows. Allowed: read-only views and status queries, session creation (login), read-API `last_used_at`, required audit events, server heartbeat writes, recording of hosted results and the dispatch sweeper's unknown-outcome recording, and the reset and maintenance CLI commands. Refused with ENVIRONMENT_RESET_IN_PROGRESS: intake, approval decisions, every governance mutation (including alert status changes and monitoring configuration), execution attempts and starts, output release, evidence export (it writes an audit event), the expiry sweeper (kept stopped as a deliberate safety choice, not a requirement conflict: R29.22 permits time-driven expiry until Quiescence but does not require it, and expiry changes governed state; design 8.6 had it running), the monitor, and the requester-session issuance of the demo console. The Operator CLI's credential commands are covered in item 6.
6. **Operator CLI during MAINTENANCE.** Refused: `issue-integration-key`, `mcp-token issue` and `mcp-token revoke`. Allowed: the reset and maintenance commands and the read-only `mcp-token list`. (`revoke-integration-key` is a protective action not named in the decision and is allowed.)
7. **H-07 moves to task 27.2.** In 27.1, admission and heartbeats are tested with a library-level mode transition.
8. **Runtime for the image (amends 8.2 and 8.7).** Every package is `noEmit` and runs through `tsx`. The image keeps that runtime (it installs the pinned `tsx`); no build system is changed for Docker.
9. **Performance (amends 10.4).** The server records elapsed times of `evaluate()` and of the intake transaction to a local, non-secret JSON-lines file named by `PGG_TIMING_LOG` (no payload, no identifiers beyond a timing name). No route is added. The perf harness reads that file and prints p50, p95 and p99. It uses a dedicated disposable `pgg_perf` database, never `pgg_dev` or `pgg_test`. The real run is manual; only `perf -- --dry-run` is automated.
10. **Reset audit trail.** In the old database the operator records reset start, export taken or skipped, operator identity, UTC time, previous generation and each phase change. Teardown destroys that database. The new environment's seed writes its FIRST audit event: the reset completion, with the new generation, operator, UTC time, previous generation and whether an export was taken or skipped. Pre-reset audit history does not survive teardown, and no continuous or tamper-proof chain across a teardown is claimed.
11. **Documents.** `docs:check` accepts the negated phrases "not tamper-proof" and "not exactly-once provider execution" and rejects unqualified affirmative claims. `THIRD_PARTY_NOTICES.md` is generated from `package-lock.json` and lists runtime and development packages in separate sections. `ORIGINALITY.md` exists. `LICENSE` is not created; D-LIC is open. The disposable reset-test database is `pgg_reset_check`.
12. **Recorded at implementation (S6, no new decision).** (a) Quiescence is the mode MAINTENANCE, no server heartbeat newer than 20 s, and no dispatch lease with `released_at IS NULL`; a DISPATCHED request with no active lease and every OUTCOME_UNKNOWN request are reported, not blocking. (b) The reset export is `reset-export/1`, built only from the operator role's read grants; it holds no Material Parameters, digests, model output, requester references, idempotency keys or audit payloads, and the audit event records its SHA-256 and size, not its path. (c) Teardown carries the phases of the reset, and the export digest if one was taken, into the new environment's first audit event (`ENVIRONMENT_RESET_COMPLETED`), because the old audit history is destroyed by the drop; the seed inputs are checked before the drop, and a failure after it is reported as INCOMPLETE with the recovery steps. (d) After teardown an old requester reference is unknown (the database that stored it is gone): a lookup is 401 and an intake is recorded INCOMPLETE. ENVIRONMENT_GENERATION_MISMATCH applies to a generation supplied in a request body. (g) Teardown re-seeds the seed file; at the time of S6 that file's integration had no version or owner, so a reset did not resolve EX-1. **Superseded by 13.**
13. **EX-1 resolution (owner-approved option b, after checkpoint 31).** The seed schema requires `vendor_id`, `version` and `owner` on every seeded integration (a seed that omits one is rejected, as is an unknown vendor or a non-human owner), and the seed registers its integration as a labelled demonstration fixture: name "Support & Refund Demo Integration", vendor "PurposeGovGate Demo" (a new seeded demonstration vendor), version `1.0.0-demo`, owner `demo-business-owner`, status ACTIVE. The established bootstrap path for the key (the environment key the seed hashes) is unchanged, and `registered_by` stays empty so the row never claims an authenticated person registered it. The data-derived exception notice and the "not recorded" labels remain for any environment that still holds an incomplete integration. (e) The performance harness generates its load itself (node `http`, open loop, no new dependency) in place of autocannon. (f) The admission refusal of an alert status change, an evidence export and the credential commands was added in 27.1 and tested first.
