# Render implementation plan (prepared, nothing deployed)

**Status.** Preparation only. No Render workspace change, project, database, service, API key, GitHub grant, secret, deploy, DNS record or spend exists because of this plan or of [`render.yaml`](../render.yaml). Every stage below needs its own explicit approval. **Public exposure is blocked** until the login-lockout issue (Limitations, L1) is fixed or its risk is explicitly accepted.

**Base.** Prepared on branch `render` from `ab780cf1047fd55497ea54832a7b8176271ab9ec` (the merge of pull request 3), as uncommitted changes. It revises the earlier proposal on branch `docs/render-implementation-plan` (commit `42ce066`, planned against `cf0195f`), which was read but not merged or cherry-picked. The revision that is finally deployed is chosen at approval A0, and every stage re-checks that the commit Render shows is that revision.

## Evidence classes

- **Checked in the repository.** Read from the code, or asserted by a unit test on this branch. These checks read files and configuration; none of them starts a service or touches a database.
- **Render documentation.** Stated in Render's documentation or Blueprint schema (read 2026-11-23, sources at the end). Not tried against a real Render account.
- **Unverified.** Not stated clearly anywhere, or depends on a provisioned environment. Each is checked at the stage named, after approval.

**Repository verification so far (local, no database, no service started):**

| Run | Patch (sha256 of the complete uncommitted patch) | Result | Evidence |
|---|---|---|---|
| Original preparation | `151f351d058510443db16f0a3f3aa7d644177f20caa2316421b29bf79f1b8da0` | Fresh `npm ci --no-audit --no-fund` (exit 0). Core 14 files and 161 tests, agent 5 files and 92 tests, server unit 19 files and 282 tests; typecheck, lint, `docs:check`, `check:secrets` and `git diff --check` all exit 0 | `/Users/ohm/pgg-ui-evidence/render-verify-20261123T202751Z/` |
| Correction patch (this revision) | recorded in the change report, which cannot be written into the file it hashes | The same eight checks, run once each on the already-installed dependencies | `/Users/ohm/pgg-ui-evidence/render-correction-20261123T205504Z/` (`checks.log` and one log per check) |

## Target

```
browser --HTTPS--> pgg-demo-web (public web service, Docker, 1 instance, 1 GB disk, /healthz)
                     |   UI + /api/v1 + /gw/v1 on one origin
                     |   AGENT_HOSTPORT, plain HTTP, bearer AGENT_INBOUND_KEY
                     v
                   pgg-demo-agent (private service, Docker, `tsx apps/agent/src/index.ts`)
                     |   GATEWAY_HOSTPORT, plain HTTP, bearer INTEGRATION_KEY
                     +----------> pgg-demo-web (Gateway)
pgg-demo-web --private network, TLS no-verify--> pgg-demo-db (PostgreSQL 16, external access blocked) as pgg_app only
setup service (temporary, created by hand, NOT in render.yaml) --one-off jobs--> pgg-demo-db: role inspection, migrations (pgg_owner), seed (pgg_operator)
```

| Resource | Type and plan | Why |
|---|---|---|
| `pgg-demo-db` | Render Postgres 16, `0.1c-256mb`, 1 GB, `ipAllowList: []` | 16 is the version CI tests against. User `pgg_owner` because the migration runner connects under that role name. |
| `pgg-demo-web` | web service, `0.5c-512mb`, `numInstances: 1`, disk 1 GB | The server runs timers (heartbeat, monitor, sweeps) and must not sleep; a free web service also cannot receive the agent's private-network calls. The disk is there for the single-live-server rule: see "Restart and redeploy checks" (A11). |
| `pgg-demo-agent` | private service, `0.5c-512mb`, 1 instance | No public address. Keeps pending operations in memory. |
| setup service | background worker, `0.5c-512mb`, start command `sleep infinity`, deleted after setup | The base for one-off jobs. It holds database credentials only during setup, so it is deliberately not in the Blueprint. |

Everything is in one workspace (assumed Hobby) and one region (assumed Frankfurt), which Render documents as the condition for sharing one private network.

## Decisions

| # | Decision | State |
|---|---|---|
| D1 | Workspace plan and region | Assumed Hobby and Frankfurt in `render.yaml`. Confirmed at A0. |
| D2 | Creation route | A Blueprint (`render.yaml`), applied once at creation, with auto-sync off. See "Apply once, and dashboard drift". |
| D3 | Setup route | A temporary setup service plus one-off jobs, which needs an account API key (A5). The alternative, a temporary `/32` external allow-list, is not planned and is not approved. |
| D4 | Database TLS | `PGG_DB_SSLMODE=no-verify` on the web service and the setup service. This encrypts the connection but does not authenticate the server: Render documents that internal connections offer self-signed certificates and do not support `verify-full`. |
| D5 | Start commands | The `Dockerfile` is command-only (no `ENTRYPOINT`), so a Docker command or a job's start command is the whole command. Done in this change. |
| D6 | Internal addresses | `AGENT_HOSTPORT` and `GATEWAY_HOSTPORT` come from the Blueprint's `fromService ... property: hostport`. When a `*_HOSTPORT` variable is present, the matching URL variable must be absent. Done in this change. |
| D7 | PostgreSQL major version | 16, matching CI. |
| D8 | Budget | $12 within the window is a **monitored budget threshold**, not a cap Render enforces. See "Billing, window and deletion". |
| D9 | Login lockout and the unbounded failures map | Throttling replaces the 5-minute lockout and the failure records are bounded (see L1). A targeted account can still be kept waiting by anyone who shares its key. Public exposure stays blocked until the remaining risk is explicitly accepted (A9). |

## Documented syntax and resolved values

The Blueprint uses reference forms that Render documents. **What Render puts into each variable in this deployment is a different question, and none of it is verified.**

| Reference in `render.yaml` | Documented (Render's Blueprint specification and schema) | Unverified until provisioned, and where it is checked |
|---|---|---|
| `fromDatabase` with `property: host`, `port`, `database` | The property names are in the schema's list for databases | That `host` is the internal hostname reachable from the services, and the values themselves: A6 inspection prints `inet_server_addr()`, the database name and the server version |
| `fromService` with `property: hostport` (web service and agent) | `hostport` is in the schema's list of service properties | The port each value carries (the web service is expected at `10000`, the agent at `4100`), and whether the web service's value is filled while that service has never been healthy. An empty value is refused at startup. Checked at A3 (agent log) and A10 (S7) |
| `fromService` with `envVarKey: AGENT_INBOUND_KEY` | `envVarKey` is in the schema for `fromService` | That the agent receives the web service's generated value: A10, S7 |
| `generateValue: true` | Documented: a random base64 256-bit value, created only when the variable is missing | That later operations leave it unchanged: not relied on; rotation is covered under "Rollback and recovery" |

## What else is verified and what is not

| Topic | Evidence | Note |
|---|---|---|
| Server reads `SERVER_HOST` and `SERVER_PORT` (set to `0.0.0.0` and `10000`) | Repository | `apps/server/src/index.ts`, `render-blueprint.test.ts` |
| Web services must bind `0.0.0.0`; `PORT` defaults to 10000; private traffic to port 10000 reaches the primary HTTP server | Render documentation | Web services and private network pages |
| Free web services cannot receive private-network traffic | Render documentation | Free instances page |
| A persistent disk turns off zero-downtime deploys (the old instance stops first) and prevents scaling | Render documentation | Deploys and disks pages. Observed only at A11 |
| The shutdown delay cannot be changed with a disk (default 30 s, then SIGKILL) | Render documentation | Deploys and disks pages |
| Without the disk, a deploy would not complete: the new server refuses to start while the old one still beats, and Render cancels after 15 minutes | Repository and Render documentation | Inferred from `heartbeat.ts` and the health-check page. Not observed |
| What happens on a manual restart, a health-check restart and a crash restart with a disk attached | **Unverified**, each separately | See A11 |
| `ipAllowList: []` blocks every external connection; omitting it allows all addresses | Render documentation | Checked by read-back and an external probe at A3 |
| The database user's attributes (superuser? `CREATEROLE`?) and who owns `pgg_demo` | **Unverified** | Not documented. A6 decides |
| A Docker command replaces the image's `CMD` | Render documentation | The image has no `ENTRYPOINT`, so it does not matter whether Render keeps one. How Render runs the command (directly or through a shell), and therefore how SIGTERM reaches `tsx` and the program, is **unverified** |
| A one-off job uses its base service's latest successful build and a snapshot of its environment variables at creation; jobs are created only through the API | Render documentation | One-off jobs page. Not tried |
| A background worker can be a job base; an environment change on the base can be saved without a redeploy | **Unverified** | Observed at A4 and A5, without generalising |
| The command-only image builds and runs | **Unverified** | The earlier `ENTRYPOINT` form was built and run once (V-01). The first build of this form would be on Render at A3 |
| A fresh seed creates 8 accounts, 5 Permissions, both Business Owner approval rules and Policy Version `1.0.0` | Repository | `config/governance.seed.json`. The e2e harness seeds from the same file, and `e2e/s4-outbox.spec.ts` covers publication approval |

## Apply once, and dashboard drift

- **Applied once.** The Blueprint is applied once, at A3. After that, the dashboard holds values that differ from `render.yaml` **on purpose**:
  - `PUBLIC_ORIGINS` gets the real `https://` origin at A9; the file keeps the closed placeholder.
  - The two `sync: false` values (`PGG_APP_PASSWORD`, `INTEGRATION_KEY`) exist only in the dashboard.
- **What a later sync would do.** Render documents that a Blueprint sync can create environment variables and **change the values of existing ones**. Render keeps variables that the file omits, and ignores `sync: false` variables after creation. So a sync would at least:
  - set `PUBLIC_ORIGINS` back to the placeholder, which stops the server at its next start;
  - re-apply every other declared value: the plan, `numInstances`, the disk, the health-check path, the Docker command, the auto-deploy setting and the declared variables.
  - What it would do to values changed in the dashboard for fields the file declares is not fully documented, so it is treated as an overwrite.
- **How unintended syncs are prevented.**
  - At A3, Blueprint auto-sync is turned off, and checked off on the Blueprint's settings page. Render's default for this setting is not relied on.
  - No manual sync is run afterwards.
- **Required review before any later sync.** It needs its own approval, and before it:
  1. A reviewed commit changes `render.yaml` so that it matches the intended dashboard state, including `PUBLIC_ORIGINS` if the site is open.
  2. The current dashboard values (names and non-secret values only) are compared with the file.
  3. The approval names the commit to sync from.

## The origin placeholder is a startup barrier, not access control

`PUBLIC_ORIGINS=http://exposure-not-approved.invalid` makes the production server refuse to start, so the web service never serves the application before A9.

**It does not:**
- stop billing;
- stop Render from creating the public `onrender.com` address and routing to it (requests there get Render's own response for a service that is not up);
- stop the agent from starting.

It is not an access gate and must not be described as one.

## Creation and bootstrap order

Each stage needs its own explicit approval. **Stop conditions apply at every stage:** anything that differs from what is expected, or a price, region, workspace or commit that differs from what was approved, stops the work for a decision. There are no retries without approval.

**A0. Confirm the inputs and the standing authorizations.**
- **Inputs:** workspace and plan (Hobby), region (Frankfurt), the exact commit to apply, the cost sheet, the budget threshold and the end of the window.
- **Spend limit:** set the workspace's build-pipeline spend limit, the only spend setting assumed to exist. Hobby includes 500 minutes; more is $5 per 1,000.
- **Record explicitly** whether the owner authorizes in advance:
  - (a) suspending a service at once on an exposure incident;
  - (b) teardown at the end of the window or on the stop rules below.
- **Without these,** each needs an approval at the time, and a suspension waits for it.

**A1. Generate secrets locally, in a new empty directory outside the repository.**
- Generate fresh values for `PGG_APP_PASSWORD`, `PGG_OPERATOR_DB_PASSWORD`, `INTEGRATION_KEY` (at least 32 characters) and eight `SEED_PASSWORD_*` (at least 12 characters each). Choose a `PGG_OPERATOR_ID`; it is not secret.
- Nothing is copied from a local `.env`, nothing is printed, and the values go into a password manager.
- `PGG_OWNER_PASSWORD` is not generated: it is the database's own password, created by Render.
- `DIGEST_KEY`, `SESSION_SECRET`, `REQUESTER_HANDLE_SECRET` and `AGENT_INBOUND_KEY` are generated by Render (`generateValue`) and are not handled by a person.

**A2. Make the revision readable to Render.**
- Push the approved commit to a branch (a separate push approval).
- Grant Render's GitHub app read access to this one private repository only.

**A3. Create the Blueprint from the approved commit.**
- **This creates the first billable resources and starts the window** (see Billing).
- **What happens.** Render creates the database, the web service and the agent, and asks for the two `sync: false` values.
- **Auto-deploy off does not suppress the first deploy.** `autoDeployTrigger: "off"` only stops deploys on later commits. Creating a service builds and deploys it once.
- **Expected agent result:** it deploys and runs privately, logging `listening on http://0.0.0.0:4100`.
- **Expected web result:** its first deploy **fails on purpose**. With the placeholder, the server exits with "production requires HTTPS origins", whatever the state of the database.
- **Checks before any data exists:**
  1. The Deploys pages show the approved commit on both services.
  2. The database's access control shows no allowed range.
  3. A credential-free external connection attempt from two outside networks, with a made-up user and password, gets no PostgreSQL response.
  4. Blueprint auto-sync is off.
  5. The deploy logs of both services are inspected for secret material (see "Log inspection and secret exposure").
- **If the web service ever becomes healthy before A9,** that is an exposure incident: suspend it (as authorized at A0) and stop.

**A4. Create the setup service by hand.**
- A background worker from the same repository, `Dockerfile` and approved commit, region Frankfurt, plan `0.5c-512mb`, auto-deploy off, Docker command `sleep infinity`.
- It starts with only the non-secret variables: `PGG_DB_HOST` (the database's internal hostname from its Connect menu), `PGG_DB_PORT`, `PGG_DB_NAME=pgg_demo` and `PGG_DB_SSLMODE=no-verify`.
- Check that its latest successful deploy is the approved commit.
- Record whether saving an environment change on it triggers a redeploy.

**A5. Create an account API key for job creation, then job J0.**
- The key is account-wide. It goes into the password manager only and is revoked at A8.
- **Job J0** runs `node -e "console.log(Object.keys(process.env).filter(k => /^(PGG_|SEED_|INTEGRATION_)/.test(k)).sort().join(' '))"` and prints names only.
- **What J0 establishes:** which matching variable names that one job could see. It is an observation of a single job, **not** a test of when or how Render snapshots variables.
- The stages below therefore never rely on a removal reaching a job that already exists.

**A6. Role inspection, in two separately approved parts.**

- **Credentials, A6 and A7.** Add `PGG_OWNER_PASSWORD` (from the database's credentials, user `pgg_owner`) to the setup service. It stays only until A7 ends.
- **The program.** Both parts run from a small program that is **not yet in the repository** (open item P1). It must be written, reviewed, and its hash recorded before A6. Errors are reported by SQLSTATE and statement label only, never with values.

**Part 1: read-only inspection (job J1).** Only `select` statements, in one read-only transaction (`begin transaction read only; …; rollback;`):

```sql
select current_user, session_user, current_database(), current_setting('server_version_num'), inet_server_addr();
select rolsuper, rolcreaterole, rolcreatedb from pg_roles where rolname = current_user;
select pg_get_userbyid(datdba) as owner, has_database_privilege(current_database(), 'CREATE') as can_create
  from pg_database where datname = current_database();
select current_setting('createrole_self_grant', true);
select ssl from pg_stat_ssl where pid = pg_backend_pid();
-- collision checks: every name the migrations or Part 2 would create must be free
select rolname from pg_roles where rolname in ('pgg_app', 'pgg_operator', 'pgg_view') or rolname like 'pgg\_probe\_%';
select nspname from pg_namespace where nspname = 'pgg' or nspname like 'pgg\_probe\_%';
```

- **Part 1 passes when all of these hold:**
  - the user is `pgg_owner`, the database `pgg_demo`, the server version 16;
  - `rolcreaterole` is true, or the role is a superuser;
  - the role can create in the database;
  - TLS is on;
  - **both collision queries return no rows.**
- **On a failed check, stop.** A missing `CREATEROLE` is a blocker that needs a design decision, not a workaround.

**Part 2: transactional privileged exercise (job J2), needs a separate approval after Part 1 passes.** It confirms that the privileged statements the migrations use are allowed, without keeping anything.
- **Names.** The program generates one run suffix (`pgg_probe_<8 hex characters>`), re-runs the two collision checks for exactly those names, and stops if either returns a row.
- **The transaction** is never committed:
  ```sql
  begin;
  set local lock_timeout = '5s'; set local statement_timeout = '15s';
  create role pgg_probe_<s>_a nologin; create role pgg_probe_<s>_b nologin;
  alter role pgg_probe_<s>_a set search_path = pgg; alter role pgg_probe_<s>_a password null;
  grant pgg_probe_<s>_b to pgg_probe_<s>_a;
  create schema pgg_probe_<s>;
  rollback;
  ```
- **On any error,** the program records the failing statement's label and SQLSTATE, still issues `rollback` (an aborted transaction accepts only that), closes the connection, and reports failure. It never issues `commit`.
- **Post-rollback absence check,** on a new connection: `select rolname from pg_roles where rolname like 'pgg\_probe\_<s>%'` and `select nspname from pg_namespace where nspname like 'pgg\_probe\_<s>%'` must both return no rows. Any row is an incident: stop, and do not clean it up without a decision.
- **Part 2 passes** when every statement succeeded, the rollback completed, and the absence check is empty.

**A7. Migrations (jobs J3 and J4).**
- Add `PGG_APP_PASSWORD` (the value entered at A3) and `PGG_OPERATOR_DB_PASSWORD` to the setup service.
- **J3:** `tsx apps/server/src/db/migrate-cli.ts up`. Expect `applied to pgg_demo: 0001_roles, ..., 0010_operations`.
- **J4:** `tsx apps/server/src/db/migrate-cli.ts status`. Expect no pending migration.
- **After both succeed, remove `PGG_OWNER_PASSWORD` and `PGG_APP_PASSWORD` from the setup service before creating any further job.** Only the operator password stays, because the seed needs it.
- Removing a variable from the base does **not** erase it from jobs already created: J1 to J4 held what was present when each was created.
- **If a migration fails:**
  - Each migration runs in its own transaction and rolls back by itself, but earlier migrations stay applied.
  - The `pgg` schema and `schema_migrations` table are created before the first migration.
  - The two role passwords are set only after every migration succeeds.
  - Recovery is either a re-run after a reviewed fix, or deleting and recreating the database; each needs approval.

**A8. Seed (job J5), then clean up the setup credentials.**
- The setup service now holds only the operator password and the non-secret `PGG_DB_*` variables. Add `PGG_OPERATOR_ID`, `INTEGRATION_KEY` (the agent's value) and the eight `SEED_PASSWORD_*`.
- **J5:** `tsx apps/server/src/operator.ts seed --config config/governance.seed.json`. Expect 8 accounts.
- **If the seed fails:** it runs in one transaction, so nothing stays behind. Once it has succeeded, it refuses a second run.
- **Clean-up, in this order:**
  1. Remove every secret from the setup service.
  2. Delete the setup service.
  3. Revoke the API key.
  4. Confirm both in the dashboard.
- **What clean-up cannot reach.** Each job kept what the base held when it was created. Whether Render retains job records or their environment snapshots after the base is deleted is **unverified**.
- **Job logs are inspected, not assumed clean.** No job command is meant to print a value, but that does not establish that the logs hold none: a driver error, a stack trace or a platform message can include connection details. Each job's log is inspected as described in "Log inspection and secret exposure" below.
- **Heartbeat inspection at A11** needs a database read as the operator. Doing it means recreating a setup service with only the operator password, `PGG_OPERATOR_ID` and `PGG_DB_*`, under its own approval.

**A9. Exposure gate: blocked until L1 is fixed or its risk is explicitly accepted.**
- Read the web service's actual address from the dashboard.
- Replace `PUBLIC_ORIGINS` with exactly that `https://` origin in the dashboard, which is deliberate drift from the file, and manually deploy the approved commit.
- From this moment, anyone who has the address can load the public pages and the sign-in page.

**A10. External-browser smoke test (self-contained).** Run by the owner, from a network other than Render's, in a fresh browser profile, with the shared accounts. The prompts are the ones in `docs/DEMO.md` at the deployed commit. Record field names and statuses only, never secret values.

| # | Action | Expected |
|---|---|---|
| S0 | Open `http://<origin>/` | Redirect to `https://`, valid certificate |
| S1 | `GET /healthz`, then `GET /` | `200 {"ok":true}`; `200` HTML (the public landing page when signed out) |
| S2 | The hashed JS and CSS files the page loads | `200` with JavaScript and CSS content types |
| S3 | Without credentials: `GET /api/v1/session`, `GET /api/v1/requests`, `POST /api/v1/login` with a foreign `Origin`, `POST /gw/v1/actions` without a key | `401`, `401`, `403 origin_not_allowed`, `401 unauthorized`. A `Content-Security-Policy` header; no `Access-Control-Allow-Origin` header |
| S4 | One wrong password for one account | `401 invalid_credentials` |
| S5 | Ten wrong passwords for an account not used in later checks, then one more from a second network, then the correct password after the wait | The eleventh gets `429 too_many_attempts` with `Retry-After` of at most 30. The second network's result is recorded, because it shows whether the failure key is shared behind the proxy (L1). With no other attempts, the correct password after the `Retry-After` wait signs in. Statuses and `Retry-After` values only |
| S6 | Sign in as `demo-requester` | The Demo console; cookie `__Host-pgg_session` with Secure, HttpOnly, `SameSite=Strict` and no Domain |
| S7 | "Answer ticket TCK-1042", once | An allowed read with only the permitted fields. This shows the server-to-agent call, the agent-to-Gateway call and the shared inbound key working. No resubmission if the reply is lost |
| S8 | "Look up the HR record for EMP-001" | Denied (`DATASET_ACCESS_NOT_APPROVED`); no HR data |
| S9 | "New refund £12.50 for TCK-1042"; approve as `demo-business-owner` in a second profile; "Check my refund" as the requester | `REQUIRE_APPROVAL`, one task for the Business Owner, then one receipt without an amount |
| S10 | Dashboard, Requests, one Timeline | The pages load |
| S11 | Two more HR lookups (three in all), then Monitoring as `demo-reviewer` | Within about ten seconds, the repeated-denial Alert |
| S12 | Exposure | The agent has no public address. The external database probe from A3 still gets no PostgreSQL response |
| S13 | Render log streams of both services | No error-level job line and no crash. Secret material is checked as described in "Log inspection and secret exposure" |
| S14 | "Draft a reply for TCK-1042", "Publish the draft"; approve as `demo-business-owner`; "check my publication" | One synthetic, undelivered Outbox row; nothing sent |
| S15 | Configuration view | Policy Version `1.0.0`, five Permissions, and the two Business Owner approval rules |

**A11. Restart and redeploy checks.** Each part is reported separately. None is claimed from logs alone.

- **Evidence for "one live server",** combined:
  1. **Render's lifecycle events** for the web service, with timestamps showing whether the old instance stopped before the new one started.
  2. **Heartbeat inspection**: a read-only operator command, `tsx apps/server/src/operator.ts reset status`, run as a job with only the operator credential (A8 note). Its checklist lists the servers with a live heartbeat; expect exactly one, and its instance changes across a restart.
  3. **Functional checks** after each restart: S1, S6 and S7.
  4. **Logs:** no "another server process has a live heartbeat" and no "cannot start" line.
  - Items 2 and 3 are future checks; neither has been run.

| # | Case | How | Expected, or what is recorded |
|---|---|---|---|
| R1 | Manual restart of the web service | Dashboard restart | All four kinds of evidence above |
| R2 | Manual deploy of the same commit | Dashboard deploy of the approved commit | The same, with a fresh build |
| R3 | Health-check restart | Not induced (it would need the server to fail `/healthz` for 60 s) | Unverified. If one happens, record the events and repeat items 2 and 3 |
| R4 | Crash restart | Not induced | Unverified. Whether and when Render restarts an exited process is not documented on the pages read |
| R5 | Restart of the agent | Dashboard restart | It comes back. Its pending operations are gone (documented behaviour), and S7 works again |

**What must pass before sharing.**
- **R1, R2 and R5 must pass before A12.** Any failure stops the work for a decision.
- **R3 and R4 stay disclosed, untested limitations** unless a test of them is separately approved.
- Results from R1 and R2 (a manual restart and a manual deploy) are **not** taken to show how a health-check restart or a crash restart behaves.

**A stale heartbeat.** A server stopped without its clean shutdown leaves its heartbeat row. The next start is refused until that row is about 20 seconds old.
- Whether Render then starts it again, and when, is **not known**.
- If the web service stays down, stop. A manual restart at least 20 seconds later is a decision for the owner, not an automatic step.

**A12. Share the address and credentials** with booked reviewers, one write-capable reviewer at a time, and only after A10 and R1, R2 and R5 have passed.

**A13. Teardown** (see "Billing, window and deletion").

## Log inspection and secret exposure

No command in this plan is meant to print a secret. That intention is not evidence that a log holds none, so every log named in this plan (deploy and runtime logs at A3, A10 and A11, and each job log at A5 to A8) is inspected:
- **Who and how.** The owner compares the log with the values held in the password manager, in the Render dashboard or a local file kept outside the repository and every shared location. A matching line is never copied into a report, a ticket, a chat or this repository.
- **What is recorded.** Only the log (service or job, and time range) and "no match", or the number of matching lines and which variable name matched. Never the value or the line.
- **On a match, treat it as an exposure incident:**
  1. Stop the current stage.
  2. Rotate every secret that matched, as described under "Rollback and recovery".
  3. Ask Render whether the log can be removed; whether that is possible is unverified.
  4. Record the incident by variable name only, and wait for a decision before going on.

## Rollback and recovery

- **A bad web deploy.** Roll back only to a target revision that has been **explicitly reviewed and approved as schema-compatible** with the database as it currently is.
  - **Supporting evidence, not proof.** The migration files are unchanged between the two revisions: `git diff --exit-code <current> <target> -- db/migrations` exits 0. The directory is the repository root's `db/migrations`, the one `apps/server/src/db/migrate-cli.ts` reads and the `Dockerfile` copies. An unchanged directory alone does not establish compatibility.
  - **The review also covers:**
    - application compatibility: the target's code reads and writes the tables, columns, constraints, triggers and role grants that exist now;
    - data compatibility: rows written by the newer revision (statuses, enum values, configuration and policy versions, audit events) are ones the target can read and handle;
    - configuration compatibility: the target accepts the current environment variables (for example `AGENT_HOSTPORT`, `GATEWAY_HOSTPORT`, `PGG_DB_SSLMODE`) and the current seed and governance configuration.
  - **The approval names the target commit** and records the review. Without it, there is no rollback; the options are a reviewed fix-forward deploy or teardown.
  - Deploys never run migrations, so a schema-incompatible rollback is not repaired by the deploy.
  - With the disk, every deploy and rollback has a short outage.
- **The initial deployment has nothing to roll back to.** The web service's first deploy fails by design, so until A9 succeeds there is no earlier successful web deploy. The options are a fix-forward deploy of a newly approved commit, or teardown.
- **A stale heartbeat:** see A11.
- **A lost or exposed secret:**
  - `PGG_APP_PASSWORD` or `PGG_OPERATOR_DB_PASSWORD`: rotate by re-running `migrate-cli.ts up` from a setup job; it sets both role passwords even when no migration is pending. That means recreating a setup service with the owner credential, under approval.
  - The Render-generated keys: change the value in the dashboard and redeploy. Changing `DIGEST_KEY` or `SESSION_SECRET` ends every session.
  - `INTEGRATION_KEY`: needs the operator's revoke and issue commands.
- **An exposure incident** (the site reachable before A9, or the database reachable from outside): suspend the affected service if A0 authorized it, otherwise ask at once; record it, and stop for a decision.

## Billing, window and deletion

**Costs.** Prices are from `render.com/pricing.md`, read 2026-11-23; the page states no effective date. Assumed: a Hobby workspace ($0), per-second proration, a 30.4-day month, no regional difference.

| Item | Monthly | 7 days |
|---|---|---|
| Web service `0.5c-512mb` | $7.00 | $1.61 |
| Agent `0.5c-512mb` | $7.00 | $1.61 |
| Postgres `0.1c-256mb` | $6.00 | $1.38 |
| Database storage, 1 GB at $0.30 | $0.30 | $0.07 |
| Disk, 1 GB at $0.25 | $0.25 | $0.06 |
| Setup service, about one day | — | about $0.23 |
| Jobs and builds | per-second compute; 500 build minutes and 5 GB bandwidth included | small |
| **Total** | **about $20.55** | **about $5** |

**Budget and window.**
- **$12 is a monitored budget threshold, not an enforced cap.** No compute spending limit is assumed: the only spend setting found in the documentation read is the build-pipeline limit.
- **The window starts** at the creation time of the **first billable resource**: the earliest creation timestamp among the database and the services created at A3.
- **It ends** 168 hours later.
- A failing service is assumed to be billed while it exists.

**Monitoring.**
- Read the workspace's Billing page at every stage and at least daily.
- **Stop rules,** each leading to teardown:
  - projected spend reaching the threshold;
  - the end of the window;
  - an unresolved failure after 24 hours;
  - no approval to share by the end of the window.
- Teardown is authorized in advance only if A0 recorded it; otherwise ask at once and stop all other work meanwhile.

**Deletion decisions, confirmed at A13:**
1. Delete the web service (with its disk) and the agent.
2. Delete the setup service if it still exists.
3. Delete the database. **Decide first whether to keep anything**: by default nothing is exported, because all data is synthetic. Whether Render keeps backups or disk snapshots after deletion is unverified.
4. Remove the Blueprint and any empty project or environment.
5. Revoke the API key.
6. Remove Render's access to the repository.
7. Confirm that the Billing page shows no remaining resource.

## Limitations and open items

- **L1, the login lockout (blocks A9).**
  - Failures are counted per username and peer address. The server does not trust proxy headers, so behind Render's proxy every visitor may share one address (S5 records what the server sees).
  - After 10 failures, one sign-in attempt for that key is evaluated every 30 s; the others get `429 too_many_attempts` with `Retry-After` of at most 30. A correct password is no longer refused for 5 minutes.
  - The failure records are bounded: at most 20,000, each forgotten 5 minutes after its last failure. Records at or over the threshold are not removed early; when every record is, new keys share one overflow record.
  - **Remaining risk:** anyone who shares a key can take each 30 s slot and keep that account waiting for as long as they keep trying. The long-run guessing ceiling per key is unchanged (about 120 an hour).
  - Trusting a fixed number of proxy hops is not a safe fix: the agent, and any service in the workspace, reach the web service directly over the private network and could set any `X-Forwarded-For`. Client identity from proxy headers is deferred until S5.
  - A9 stays blocked until the owner explicitly accepts the remaining risk.
- **No site-wide access gate.**
  - An inbound IP allow-list for web services needs a Scale workspace.
  - Anyone with the address can load the public pages, the sign-in page and `/healthz`.
  - The Gateway is reachable on the public origin, protected by the integration key.
  - The origin placeholder is a startup barrier only.
- **Plain HTTP internally.** The internal hops are plain HTTP with bearer keys, on Render's private network. Database TLS is `no-verify`: encrypted, server not authenticated.
- **No backups, no custom domain, no alert delivery.**
- **P1.** The role-inspection program (both parts) has to be written and reviewed before A6.
- **The unverified items** in the tables above.
- **Release blockers, unchanged:** licence, hosting decision, demo video, public visibility, the Requests-table defect at narrow desktop widths, emulated-only zoom and text-size checks, the intermittent background-job connection timeouts, and the intermittent s5-monitoring failure.

## Sources

Render documentation, read 2026-11-23: [private network](https://render.com/docs/private-network), [web services](https://render.com/docs/web-services), [private services](https://render.com/docs/private-services), [deploys](https://render.com/docs/deploys), [health checks](https://render.com/docs/health-checks), [disks](https://render.com/docs/disks), [scaling](https://render.com/docs/scaling), [Postgres creation and connection](https://render.com/docs/postgresql-creating-connecting), [Postgres credentials](https://render.com/docs/postgresql-credentials), [Docker](https://render.com/docs/docker), [Blueprint specification](https://render.com/docs/blueprint-spec), [Blueprint schema](https://render.com/schema/render.yaml.json), [one-off jobs](https://render.com/docs/one-off-jobs), [SSH and shell](https://render.com/docs/ssh), [free instances](https://render.com/docs/free), [compute plans](https://render.com/docs/compute-plans), [pricing](https://render.com/pricing.md).
