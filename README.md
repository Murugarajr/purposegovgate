# PurposeGovGate

**Agent Action → Governance Gate.** Let agents work. Make humans accountable for what matters.

An AI agent never touches data directly. Every action goes through a gateway that checks it against registered purposes, permissions and policy, records the decision in an append-only audit trail, and only then lets it run.

> **Status: slice S1 (smallest vertical slice), awaiting review.** It covers an allowed read, a denied read, idempotent intake and a minimal audit timeline. Approvals, writes, hosted models, MCP and reset are later slices. See `.kiro/specs/purposegovgate-mvp/tasks.md`.

All data is synthetic. Nothing here calls a hosted AI model, a cloud service or a paid resource. License: not chosen yet.

## What S1 does

- Sign in as a demo account, then talk to a scripted, local agent (`SupportRefundAgent v1.0`).
- "Answer ticket TCK-1042" is allowed. The gateway reads the synthetic ticket and returns only the permitted fields.
- "Look up the HR record for EMP-001" is denied (`DATASET_ACCESS_NOT_APPROVED`). Nothing from that dataset is returned or stored in the audit trail.
- Every request has an audit timeline with ordered events, the policy version and plain-language text.
- Retrying a request with the same idempotency key resolves to the original. The same key with different parameters is rejected.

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
| `PGG_OPERATOR_DB_PASSWORD` | `npm run seed` | `pgg_operator`, the operator CLI role. Server code never reads it |
| `PGG_OPERATOR_ID` | `npm run seed` | operator name written to the first audit event |
| `PGG_DB_HOST`, `PGG_DB_PORT`, `PGG_DB_NAME` | all | non-secret database location (default `127.0.0.1:55432`, `pgg_dev`) |
| `INTEGRATION_KEY` | agent, seed | the agent runtime's gateway credential (stored only as a hash) |
| `AGENT_INBOUND_KEY` | server, agent | authenticates the server's calls to the agent |
| `DIGEST_KEY`, `SESSION_SECRET` | server | request digests and session identifiers (HMAC) |
| `SEED_PASSWORD_DEMO_*` | seed | one password per demo account |
| `PUBLIC_ORIGINS`, `SERVER_PORT`, `AGENT_PORT`, `AGENT_URL` | server, agent | non-secret addresses |
| `DATABASE_URL` | server (optional) | overrides the application connection only |
| `MODEL_*` | later slice | unused in S1 |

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
npm run test:db           # server integration tests against a separate database, pgg_test
npx playwright install chromium   # once
npm run test:e2e          # browser tests against a separate stack and database, pgg_e2e
npm run check:secrets
npm run check:mcp-deps    # apps/mcp must not reach a database driver (also checked in CI)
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

## Security notes

- Passwords and keys are stored only as hashes (argon2id, SHA-256, HMAC). `.env` is git-ignored; `.env.example` holds placeholders only.
- The browser holds only an HttpOnly session cookie (`__Host-` prefix and `Secure` in production mode) and an in-memory CSRF token. It never sees the integration key or a Requester Session Reference. The e2e test `B-01` checks this.
- In local development the cookie is named `pgg_session` and is not `Secure`, because plain `http://localhost` cannot carry Secure cookies in every browser. This is the only relaxation. Set `PGG_SECURE_COOKIES=true` for the production cookie shape, and `NODE_ENV=production` forces it and requires HTTPS origins. The e2e stack runs with the production cookie shape.
- The audit trail is append-only under application and database controls. It is **not** tamper-proof against a privileged database operator.

## Known gaps and verification limits in S1

- **NOT RUN, Docker Compose (V-01):** `docker-compose.yml` is written and parses as YAML, but Docker was never started. S1 was verified on the project-local cluster. Do not treat Docker-based startup as supported or verified until V-01 is run. Task 2.1 stays open for this reason.
- **NOT RUN, remote GitHub Actions (V-02):** the workflow was never pushed or run. `npm run ci:local` runs the same steps locally and passes.
- Details and what is needed: `.kiro/specs/purposegovgate-mvp/tasks.md`, "Verification exceptions at the S1 checkpoint".
- **Audit scope (R16.2):** an attempt to modify or delete an audit row *through the application* is rejected, rolled back and recorded as a new event. Direct SQL outside the application is rejected by PostgreSQL but is not itself recorded as an application Audit Event. Internal attempts are attributed to `application`; a future user-originated path must pass the trusted authenticated actor. See `docs/implementation-notes.md`, "R16.2".
- Refunds, approvals, writes, hosted models and MCP arrive in S2 to S5.
