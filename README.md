<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/purposegovgate-lockup-on-dark.svg">
    <img src="docs/brand/purposegovgate-lockup-on-light.svg" alt="PurposeGovGate: Agent action → governance gate" width="520">
  </picture>
</p>

<p align="center">
  <strong>Agent Action → Governance Gate.</strong><br>
  <em>Let agents work. Make humans accountable for what matters.</em>
</p>

<p align="center">
  <a href="#license"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="#tests"><img src="https://img.shields.io/badge/tests-708%20unit%20%7C%20641%20db%20%7C%2058%20e2e-brightgreen.svg" alt="Tests: 100% Pass"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/node-%3E%3D22-informational.svg" alt="Node >= 22"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/postgresql-16%20%7C%2017-blue.svg" alt="PostgreSQL 16/17"></a>
</p>

<p align="center">
  <img src="docs/brand/dashboard-preview.jpg" alt="PurposeGovGate Dashboard with Halloween Gatehouse and 3D Ghost Sentinels" width="100%">
</p>

## Live demo

- URL: https://pgg-demo-web.onrender.com
- YouTube: https://youtu.be/gm1ZBxpsVDk
---

## Overview

### Why PurposeGovGate?

As AI agents increasingly gain autonomy to execute database reads, draft customer replies, issue refunds, and trigger external API operations, enterprises face an acute governance challenge:

1. **Unchecked Agent Execution**: Directly granting agents database credentials or service API keys creates unacceptable risks of data leaks, unreviewed high-impact operations, and unrecoverable downstream side effects.
2. **Missing Separation of Duties**: Critical business actions (such as financial refunds or outbound customer communications) frequently execute without explicit, independent human authorization.
3. **Audit Fragmentation**: Traditional API logs capture raw network payloads but fail to connect actions back to agent intent, designated purpose, cryptographic policy versions, or accountable human approvals.
4. **All-or-Nothing Access**: Developers struggle to implement least-privilege scoping without building complex, brittle bespoke gateways for each agent integration.

**PurposeGovGate** solves this problem by inserting an authoritative, policy-enforcing governance gate between autonomous agents and production systems. An AI agent never touches databases or external services directly. Every action is mediated, checked against pre-registered purposes and policies, cryptographically signed, and recorded in an append-only audit trail before anything runs.

### Key Benefits

- **Pre-Execution Policy Gate**: Deterministically evaluates every request against registered purposes, risk tiers, and granular permission boundaries before dispatching any operation.
- **Human-in-the-Loop Accountability**: High-impact operations automatically halt and generate approval tasks for designated role owners (Business Owner, Data Owner, Security Owner). The requester can never approve their own action.
- **Two-Phase Hosted AI Reservations**: Hosted model operations use atomic dispatch reservations to prevent duplicate dispatches during network retries or transient crashes.
- **Asymmetric First-Release Protection**: If an agent is suspended or its permissions revoked while an operation is in flight, the gate permanently withholds the generated output.
- **Continuous Operational Monitoring ("Watchtower")**: An automated evaluation engine continuously inspects telemetry against 8 formal checks (detecting repeated denials, out-of-scope access, high-impact tool volume, and phrase anomalies).
- **Accessible & Responsive Experience**: High-contrast, WCAG 2.1 AA keyboard-first interface featuring accessible modal dialogs, skip navigation, and playful Halloween-themed sentinel spirits guiding operators through the governance journey.

---

> **Submission Status**: All functional slices (S1 through S6) are fully implemented, verified, and accepted. The complete test battery passes 100% locally and in CI: 708/708 workspace unit tests, 641/641 database integration tests across 71 suites, and 58/58 Playwright end-to-end browser specifications (including zero-axe accessibility violations across all views).

All demonstration data is synthetic (`docs/DEMO_DATA.md`). By default and across all automated tests, the model provider is a deterministic local stub making zero network calls.

---

## What it does

PurposeGovGate is organized into six functional governance stages:

### S1: Purpose-Bound Intake & Access Governance
- Unauthenticated visitors can browse public platform views (landing page, About us, Contact, and Limitations) which show static descriptions only and make zero API calls.
- Authenticated demo agents communicate through the gateway using assigned integration credentials.
- Permitted queries (e.g., `"Answer ticket TCK-1042"`) are authorized and return only least-privilege fields.
- Prohibited queries (e.g., `"Look up the HR record for EMP-001"`) are rejected with explicit reason codes (`DATASET_ACCESS_NOT_APPROVED`), ensuring no protected data is returned or stored.
- Every interaction creates an immutable audit timeline. Replays with matching idempotency keys resolve idempotently to the original request; altered payloads with reused keys are rejected.

### S2: Separation of Duties & Atomic Human Approval
- High-impact requests (such as `"New refund £12.50 for TCK-1042"`) require human sign-off. The gateway transitions the request to `REQUIRE_APPROVAL` and assigns an approval task to the Business Owner.
- Separation of duties is strictly enforced: `demo-requester` cannot approve their own submission (`REQUESTER_CANNOT_APPROVE`).
- `demo-business-owner` inspects redacted parameters and cryptographic request digests in the **Approvals** queue and approves.
- Once approved, the agent executes the refund. In a single database transaction, the gateway validates active state, consumes the approval, records the execution, and writes immutable audit evidence.
- The requester receives a minimal operation receipt (request ID, outcome reference, timestamp, target ticket: no financial amount). Retries return the original receipt without double-executing.
- `demo-auditor` can view the audit trail and export a portable, redacted evidence bundle (`evidence-bundle/1`).

### S3: Dynamic Governance & Invalidation Fan-Out
- Administrators can immediately suspend an agent (`AGENT_NOT_ACTIVE`), invalidating all open requests, pending tasks, and approvals in a single atomic transaction.
- Resuming an agent does not revive canceled requests; a new request and distinct approval cycle are required.
- Governance configurations (vendors, models, use cases, datasets, tools, permissions, and policy rules) are versioned. Downward tier transitions require proposal review by an independent Reviewer (`demo-reviewer`).
- Any in-flight request whose applicability becomes indeterminate during a policy edit is blocked pending human re-evaluation.

### S4: Hosted Model Operations & Safe Output Release
- When an agent requests AI drafting, the governance server reserves a dispatch lease before calling the provider.
- Output is stored in an intermediate state and is only released after explicit client authorization.
- If an agent is suspended prior to first release, the gate permanently withholds the output (`OUTPUT_WITHHELD`).
- Approved drafts can be published to an outbox, creating synthetic, undelivered entries without dispatching external messages.

### S5: Watchtower Monitoring & Read-Only MCP
- An internal monitoring loop evaluates recorded facts against 8 checks: repeated denials, unapproved tool calls, out-of-scope data access, excessive data volume, tool usage frequency, synthetic cost thresholds, phrase checks, and output length bounds.
- When thresholds are crossed, structured Alerts are routed to designated role owners with actionable recommendations.
- A dedicated Model Context Protocol (MCP) server (`apps/mcp`) exposes 6 read-only tools via stdio (`list_agents`, `get_agent_scope`, `get_pending_approvals`, `get_request_audit_timeline`, `list_alerts_and_violations`, `explain_decision`), secured by scoped, time-bounded tokens.

### S6: Maintenance Mode, Quiescence & Generation Resets
- Operators can place the environment into maintenance mode via CLI, displaying a site-wide banner and blocking state-changing operations with `ENVIRONMENT_RESET_IN_PROGRESS`.
- The system drains active dispatches and verifies quiescence before permitting schema teardown or generation increments.

---

## Quick start

### Prerequisites

- **Node.js**: Version 22 or newer (pins `22` in `.nvmrc`).
- **PostgreSQL**: Version 16 or newer CLI binaries (`initdb`, `pg_ctl`, `createdb`) available on your system `PATH`, **or** Docker.
- **Port Allocation**: The project runs its own isolated local PostgreSQL cluster on port **55432** (or configured via `PGG_DB_PORT`). It will not interfere with system PostgreSQL services on port 5432.

### Step-by-Step Setup

```sh
# 1. Clone the repository and install dependencies
git clone https://github.com/Murugarajr/purposegovgate.git
cd purposegovgate
npm ci

# 2. Generate cryptographically random local secrets (.env)
npm run gen:secrets

# 3. Initialize and start the project-local PostgreSQL cluster
node scripts/db-local.mjs init
node scripts/db-local.mjs start

# 4. Create the development database and apply schema migrations
npm run db:create
npm run db:migrate

# 5. Seed synthetic demonstration accounts, policies, and integrations
npm run seed

# 6. Start the development server and agent stack
npm run dev
```

> **Using Docker for PostgreSQL**: Alternatively, run `docker compose up -d db` instead of `db-local.mjs init` and `start`. Both options bind to port `55432`.

### Accessing the Application

Open **http://localhost:4040** (or your configured `PUBLIC_ORIGINS`) in your browser:
- Public visitors can explore the landing page, architecture overview, contact directories, and documented limitations without authentication.
- Clicking **Try the demo** or **Open demo** opens the accessible sign-in modal.
- To sign in directly, use one of the seeded demonstration personas below. Passwords are generated in your local `.env` file (e.g., `SEED_PASSWORD_DEMO_REQUESTER`).

### Demo Personas

| Username | Role | Primary Responsibilities |
| :--- | :--- | :--- |
| `demo-requester` | Requester | Submits support queries, drafts replies, requests refunds |
| `demo-business-owner` | Business Owner | Approves financial refund requests and outbound publications |
| `demo-security-owner` | Security Owner | Reviews access alerts, manages security policies, handles suspensions |
| `demo-admin` | Administrator | Configures governance policies, edits thresholds, manages integration lifecycles |
| `demo-reviewer` | Reviewer | Approves sensitive configuration proposals, manages alert statuses |
| `demo-auditor` | Auditor | Inspects the full immutable audit trail, exports compliance evidence bundles |
| `demo-data-owner` | Data Owner | Governs dataset access boundaries and data classifications |
| `demo-legal-owner` | Legal Owner | Oversees legal classifications and compliance governance |

To stop the development environment, press `Ctrl+C` in your terminal, then shut down the local database:
```sh
node scripts/db-local.mjs stop
```

---

## Demo script

For a comprehensive 15-minute guided walkthrough covering all 6 governance slices—including approved reads, denied HR lookups, multi-party refund authorizations, agent suspensions, AI draft withholdings, and monitoring alerts—refer to the step-by-step runbook in [`docs/DEMO.md`](docs/DEMO.md).

All demonstration scenarios operate strictly on synthetic fixtures described in [`docs/DEMO_DATA.md`](docs/DEMO_DATA.md).

---

## Limitations

The application's in-app Limitations page displays the following exact disclosures. They are repeated here verbatim:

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
- A status lookup by request ID or idempotency key returns permitted status metadata only. A matching retry of a committed local write may return the authorized, redacted Operation Receipt, with no second effect.
- A confirmed hard authorization denial on the first release of a model result sets the request to OUTPUT_WITHHELD, which is terminal, so that result is withheld permanently. A denial on a later retrieval of an EXECUTED result withholds only that attempt and the status stays EXECUTED. If applicability cannot be determined, only the current attempt is withheld and the result stays pending release.
- An infrastructure failure (a lock timeout, a connection loss, an audit-write failure or a policy-engine exception) is not an authorization denial. It is reported as a response-only result and never sets OUTPUT_WITHHELD.
- An ALLOW outcome means allowed under configured policy. No outcome is described as legally compliant or certified. The System does not claim to prevent all harmful actions and is not production-ready for audit retention or records-management compliance.
- Every cost figure is a synthetic estimate in simulation units. It is not vendor billing or actual spend.

---

## Intentional behaviors

The following deliberate architectural behaviors are documented, tested, and enforced:

1. **Intentional behavior 1.** A status lookup by request ID or idempotency key returns permitted status metadata only. A matching retry of a committed local write may return the authorized, redacted Operation Receipt, with no second effect.
2. **Intentional behavior 2.** A confirmed hard authorization denial on the first release of a model result sets the request to OUTPUT_WITHHELD, which is terminal, so that result is withheld permanently. A denial on a later retrieval of an EXECUTED result withholds only that attempt and the status stays EXECUTED. If applicability cannot be determined, only the current attempt is withheld and the result stays pending release.
3. **Intentional behavior 3.** An infrastructure failure (a lock timeout, a connection loss, an audit-write failure or a policy-engine exception) is not an authorization denial. It is reported as a response-only result and never sets OUTPUT_WITHHELD.

---

## Tests

PurposeGovGate maintains strict test isolation: each suite operates against dedicated, isolated databases (`pgg_dev` for manual exploration, `pgg_test` for integration tests, and `pgg_e2e` for Playwright runs).

```sh
# Linting & static typing
npm run lint && npm run typecheck

# Fast unit tests (pure logic, schemas, policy evaluation - 708 tests)
npm test

# Database integration suite against local PostgreSQL cluster (641 tests)
npm run test:db

# Playwright browser end-to-end tests (58 full user journeys & a11y checks)
npx playwright install chromium
npm run test:e2e

# Security, dependency & code boundary audits
npm run check:secrets       # Scans 400+ files to guarantee no committed credentials
npm run check:mcp-deps      # Verifies MCP server cannot reach DB drivers or server internals
npm run check:test-code     # Ensures zero test code or mocks leak into production bundles
npm run docs:check -- --final # Validates submission documents, verbatim statements, and license

# Performance configuration dry-run
npm run perf -- --dry-run

# Run full local CI sequence
npm run ci:local
```

---

## Layout

```
purposegovgate/
├── .kiro/                    # Spec-driven development docs
├── packages/
│   └── core/                 # Pure governance engine: policies, schemas, digests, redactions
├── apps/
│   ├── server/               # Fastify gateway API, human console API, auth, db migrations
│   ├── agent/                # Deterministic support agent runtime (zero direct DB access)
│   ├── web/                  # React 19 SPA: public views, demo console, approvals, audit
│   └── mcp/                  # Stdio read-only MCP server (6 tools via HTTP client)
├── db/
│   └── migrations/           # Versioned SQL migrations (forward and rollback)
├── config/
│   └── governance.seed.json  # Seed specification for accounts, agents, rules, and assets
├── e2e/                      # Playwright browser automation & axe accessibility specs
├── scripts/                  # Cluster management, secret generators, and validation checks
└── docs/                     # Specifications, architecture runbooks, and submission records
```

---

## Reset and maintenance

Operators can transition the gateway into maintenance mode to safely perform schema updates or generation resets without corrupting in-flight requests:

```sh
# Enter maintenance mode (displays banner, refuses new state-changing actions)
npm run -s operator -- reset start

# Await quiescence (drains active dispatch leases and server heartbeats)
npm run -s operator -- reset drain

# Export sanitized governance state
npm run -s operator -- reset export --out /tmp/pgg-export.json

# Teardown disposable database and re-seed clean generation
npm run -s operator -- reset teardown --config config/governance.seed.json --confirm-database pgg_dev
```

Audit history from before a teardown does not survive schema recreation, and the system makes no claim of a continuous or tamper-proof audit chain across resets. See [`docs/RESET.md`](docs/RESET.md) for the complete operational runbook.

---

## Deployment

Container configuration is defined in [`Dockerfile`](Dockerfile) and [`.dockerignore`](.dockerignore). The image runs both the server and agent as an unprivileged, non-root user (`uid 10001`) with a read-only root filesystem and no baked-in credentials.

Production deployments require `NODE_ENV=production`, which enforces secure cookie configurations (`__Host-` prefix) and mandates HTTPS origins for all browser traffic. Additional deployment guidelines, Render Blueprint plans, and TLS setup are detailed in [`docs/DEPLOY.md`](docs/DEPLOY.md).

---

## Performance

The automated benchmark harness (`npm run perf`) validates latency and throughput against configured performance targets under a standardized workload (5 synthetic agents, 10 requests/second, 60 seconds). Automated dry runs verify the benchmarking harness without modifying state. Details on target metrics and measurement criteria are documented in [`docs/EVALUATION.md`](docs/EVALUATION.md).

---

## How Kiro was used

PurposeGovGate was built following Kiro's spec-driven development methodology:

1. **Specification First**: Detailed specifications in `.kiro/specs/purposegovgate-mvp/` established 34 formal requirements, threat models, and acceptance criteria before implementation commenced.
2. **Phase-Gated Slices**: Development progressed sequentially across slices S1 through S6, with explicit human checkpoints verifying scope, test coverage, and security boundaries at each transition.
3. **Negative Preflight Testing**: Critical safety mechanisms (such as lock-upgrade prevention, shared-transaction integrity, and maintenance isolation) were validated using intentional negative test fixtures.
4. **Transparent Evidence**: Implementation notes ([`docs/implementation-notes.md`](docs/implementation-notes.md)) transparently document design decisions, verified bounds, and operational constraints.

---

## Originality and third-party software

> PurposeGovGate combines a registered agent inventory, purpose-bound least-privilege permissions, pre-execution policy enforcement, human approval for high-impact actions, append-only audit evidence, and operational monitoring in one focused agent-governance workflow. It does not claim to invent agent identity, authorization, audit logging, or AI governance.

An in-depth analysis of overlapping technologies, design differentiators, and deliberately excluded features is provided in [`docs/ORIGINALITY.md`](docs/ORIGINALITY.md). All open-source dependencies and their respective licenses are cataloged in [`docs/THIRD_PARTY_NOTICES.md`](docs/THIRD_PARTY_NOTICES.md).

---

## License

This project is licensed under the **MIT License**. See the [`LICENSE`](LICENSE) file for details.
