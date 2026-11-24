# Deployment runbook: one host or a private network, nothing provisioned

**Status.** This describes how the container image is meant to be used. Nothing here has been provisioned, and anything that provisions something needs the owner's explicit approval.

- **The image.** The earlier form of the `Dockerfile` (`ENTRYPOINT ["tsx"]` plus `CMD ["apps/server/src/index.ts"]`) was built and run once on a local machine (V-01, commit `48d5022`; see the README). The `Dockerfile` has since changed to a command-only form (`CMD ["tsx", "apps/server/src/index.ts"]`, no `ENTRYPOINT`) so that a hosting platform's start command replaces the whole command. **That form has not been built or run.**
- **Static checks.** `apps/server/test/unit/dockerfile.test.ts` reads the `Dockerfile` and `.dockerignore` and checks that no credential is baked in or sent to the build, the runtime user is not root, the pinned `tsx` matches `package-lock.json`, the image has no `ENTRYPOINT`, and every copied file is in the build context.
- **Render.** A Render Blueprint, [`render.yaml`](../render.yaml), and its plan, [RENDER-IMPLEMENTATION-PLAN.md](RENDER-IMPLEMENTATION-PLAN.md), are prepared and not applied. `apps/server/test/unit/render-blueprint.test.ts` reads the Blueprint with the repository's own subset parser and checks its declared configuration; it is not Render-side validation and says nothing about the values Render resolves.

## Shape

One `server` process, one `agent` process, and PostgreSQL, on one host or a private network. A second live server is refused at startup (`process_heartbeats`, design 8.7) unless the environment is in MAINTENANCE. A running server renews its slot every 5 s, and retries once after 1 s when a renewal fails. After 15 s without a successful renewal it is fenced: new background-job runs pause, and state-changing requests (login and logout included) get `503 {"error":"server_fenced"}` with `Retry-After: 5`. It resumes on the next successful renewal, once it has confirmed that no other server holds a live slot (outside MAINTENANCE). If its own slot row is gone, because another server claimed the slot after it went stale, it shuts down cleanly and exits with code 3; it does not re-create the row. This limits the effect of database connection failures on the single-server rule; it does not explain or remove those failures. A reverse proxy in front terminates HTTPS. Browsers talk to the server, the server talks to the agent and the database, and the agent talks to the server's Gateway. The operator command line runs as a separate, short-lived container.

```
browser --HTTPS--> reverse proxy --> server (SERVER_PORT 4000) --> PostgreSQL
                                        ^  |
                    Gateway, integration key  |  agent turns, inbound key
                                        |  v
                                     agent (AGENT_PORT 4100)
operator (host shell) --> one-off container --> PostgreSQL
```

The server calls the agent during a request (a 20 s timeout), and the agent calls the server's Gateway back while that request is open, so both directions must work.

## The image

One image, three uses. The default command is the server. The `tsx` runtime is kept, because every package of this repository runs from TypeScript source; the image installs the exact `tsx` version the lock file pins, and no build system is changed for Docker.

There is no `ENTRYPOINT`. A command given at start replaces the default command completely, so it names `tsx` itself:

```bash
docker build -t purposegovgate .                                        # the command-only form: NOT RUN
docker run ... purposegovgate                                           # server
docker run ... purposegovgate tsx apps/agent/src/index.ts               # agent
docker run --rm ... purposegovgate tsx apps/server/src/operator.ts reset status      # operator command line
```

The base image is `node:22-bookworm-slim` (the major of `.nvmrc`; glibc, which the `argon2` prebuilt binary needs). The tag is not pinned to a digest. Before a real deployment, resolve it once (`docker buildx imagetools inspect node:22-bookworm-slim`) and build with `--build-arg NODE_IMAGE=node:22-bookworm-slim@sha256:<digest>`.

The code in the image is owned by root and read-only to the application user (uid 10001). Start containers with `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges` where the host allows it. `tsx` needs the temporary directory. The application user has no home directory and no login shell, so platform shell or SSH access into the container is not available.

## Secrets

No secret is in the image, in the build context, or in any file of this repository. They come from the host's secret store when a container starts, as environment variables. Give each process only what it needs:

| Process | Variables | Never |
|---|---|---|
| server | `PGG_DB_HOST`, `PGG_DB_PORT`, `PGG_DB_NAME`, `PGG_APP_PASSWORD`, `DIGEST_KEY`, `SESSION_SECRET`, `REQUESTER_HANDLE_SECRET`, `AGENT_INBOUND_KEY`, `AGENT_URL` or `AGENT_HOSTPORT`, `PUBLIC_ORIGINS` (https only), `SERVER_HOST`, `SERVER_PORT`, `NODE_ENV=production`; optional `PGG_DB_SSLMODE`, `WEB_ROOT` | the owner or operator database password, `INTEGRATION_KEY`, `SEED_PASSWORD_*`, `DATABASE_URL` together with `PGG_DB_SSLMODE` |
| agent | `INTEGRATION_KEY`, `AGENT_INBOUND_KEY`, `GATEWAY_URL` or `GATEWAY_HOSTPORT`, `AGENT_HOST`, `AGENT_PORT` | any database variable or password |
| migrations, one-off | `PGG_OWNER_PASSWORD`, `PGG_APP_PASSWORD`, `PGG_OPERATOR_DB_PASSWORD`, `PGG_DB_*` (including `PGG_DB_SSLMODE` when the server uses it) | the seed passwords, `INTEGRATION_KEY` |
| operator and seed, one-off | `PGG_OPERATOR_DB_PASSWORD`, `PGG_OPERATOR_ID`, `PGG_DB_*`; for the seed also `INTEGRATION_KEY` (the agent's value; only its hash is stored) and `SEED_PASSWORD_*` | the application and owner passwords |
| teardown, one-off | the operator variables, plus `PGG_OWNER_PASSWORD`, `INTEGRATION_KEY`, `SEED_PASSWORD_*`, `PGG_RESET_ALLOWED_DATABASES`, and the seed file mounted read-only | |

The server and the agent therefore cannot run any DDL. Generate each value at random for the environment it is used in (`npm run gen:secrets` does this for a local development `.env` only; never copy a local `.env` to a host), keep them out of shell history, and rotate any value that has been pasted somewhere shared. If a `.env` file is used on the host at all, it is outside the repository, mode 0600, and read only by the start script.

`WEB_ROOT` defaults to the built UI next to the server code (`/app/apps/web/dist` in the image). Without the built UI the server still answers `/healthz` and the API but serves no page.

## Internal addresses

The two internal hops are plain HTTP, authenticated by bearer keys (`AGENT_INBOUND_KEY` towards the agent, the integration key towards the Gateway). Keep them on loopback or a private network.

- **Server to agent:** `AGENT_URL` (a full URL, the local form, default `http://127.0.0.1:4100`) or `AGENT_HOSTPORT` (`host:port`, which the server turns into `http://host:port`).
- **Agent to Gateway:** `GATEWAY_URL` (default `http://127.0.0.1:<SERVER_PORT>`) or `GATEWAY_HOSTPORT`.
- **Presence decides.** When the `host:port` variable of a hop is present, the matching URL variable must be absent; a URL variable that is present at all is refused, even when it is empty or whitespace. When the `host:port` variable is absent, the URL variable is used exactly as before.
- **Other refusals at startup:** a `host:port` with a scheme, path, query, credentials or a port outside 1 to 65535, and a `host:port` variable that is present but empty or whitespace.

## HTTPS

With `NODE_ENV=production` the server refuses to start unless every origin in `PUBLIC_ORIGINS` is an `https://` origin and cookies are secure (R9.9). That check is the whole of the HTTPS enforcement in the code; the certificate, the redirect from HTTP, the TLS settings and the proxy are the host's job. The server does not trust `X-Forwarded-*` headers (`trustProxy` is off), so a proxy cannot change what it sees; log lines show the proxy's address, and the login lockout counts failures per username and proxy address (see the limitations in the Render plan). Bind the server to a private interface (`SERVER_HOST`), and publish the port only to the proxy.

## Database TLS (opt-in)

`PGG_DB_SSLMODE` adds TLS to every connection built from the `PGG_DB_*` variables: the server, the migrations, the operator command line, reset and teardown. **Unset, empty or whitespace changes nothing**: the connection is exactly the local one. The accepted values mean the following in the pinned `pg` driver (read from the driver's parsing of the URL; not tried against a TLS-enabled database in this repository):

| Value | Encryption | Server authenticated |
|---|---|---|
| unset, empty, whitespace or `disable` | no | no |
| `no-verify` | yes | **no**: the certificate is not checked. This protects the traffic from being read on the network, not from an active impostor. Use it only where the database offers self-signed certificates on a private network |
| `verify-full` | yes | yes: the certificate is checked against Node's trusted CA store and the host name |

`require`, `prefer`, `allow` and `verify-ca` are refused, because this driver version does not give them their libpq meaning (`require` currently behaves like `verify-full` and is deprecated). Any other value is refused too. `DATABASE_URL` together with `PGG_DB_SSLMODE` is refused: put `sslmode` inside `DATABASE_URL` instead. A `DATABASE_URL` that is present but empty or whitespace stops the server at startup, before any connection URL is chosen; remove the variable to use the `PGG_DB_*` variables.

## Database and first start

PostgreSQL must already exist, with a database the `pgg_owner` role can create a schema in, and `pgg_owner` must be allowed to create roles (migration `0001` creates `pgg_app`, `pgg_operator` and later `pgg_view`; the local development cluster makes `pgg_owner` a superuser). A managed database is usually not a superuser: check the owner's attributes first (the read-only role probe in the Render plan). The application and operator passwords are set from `PGG_APP_PASSWORD` and `PGG_OPERATOR_DB_PASSWORD` when migrations run, so the migration container needs those two as well as the owner password.

```bash
# one-off, with the owner credential:
docker run --rm --env-file <(secret-store-export migrate) purposegovgate tsx apps/server/src/db/migrate-cli.ts up
# one-off, with the operator credential and the seed secrets, to load the synthetic demonstration data:
docker run --rm --env-file <(secret-store-export seed) purposegovgate tsx apps/server/src/operator.ts seed --config config/governance.seed.json
```

(`secret-store-export` stands for whatever your secret store provides; it is not a tool in this repository.) The data is synthetic. The seeded integration is labelled demonstration data with a recorded vendor, version and owner (EX-1, see the README). The seed refuses to run on an environment that is already seeded.

A fresh seed from `config/governance.seed.json` creates eight accounts, five Permissions (two datasets and the refund, draft and publish tools), the two Business Owner approval rules (financial operations and external communication) and Policy Version `1.0.0`. A database that was seeded from an older revision and changed through Configuration afterwards can show a different Policy Version.

## Operator access

Every operator action is a command run with a named `PGG_OPERATOR_ID`, in a one-off container that is not attached to any published port. There is no HTTP route for reset, maintenance, teardown or token issue. The reset runbook is `docs/RESET.md`. Evidence exports go to a directory you mount from outside the image, for example `-v /var/pgg-exports:/exports` (mode 0700, owned by uid 10001), and are handled as that runbook says.

## Health

`GET /healthz` on the server port returns `{"ok":true}` and checks nothing else. The server opens its port only after it has reached the database and claimed the single server slot, so the first healthy answer also means those two succeeded at start. A later database outage does not change `/healthz`. This is deliberate, and it holds while the server is fenced as well: `/healthz` keeps answering `200`, so a host health check does not restart the server in a loop while its database is unreachable. Fencing shows in the server log ("heartbeat fenced") and in the `503 server_fenced` answers to state-changing requests. The image defines no `HEALTHCHECK`, because the server and the agent differ; define one in the host's service definition for the server. The agent has no health route (every route needs its inbound key); a TCP check on its port is the available signal.

## What this does not cover

- Provisioning: hosts, accounts, networks, DNS, certificates, a managed database. None exists. The Render plan covers one specific, not yet approved, setup.
- Backups. The database holds the audit history; back it up with the host's tools. A reset export is a redacted summary, not a backup.
- More than one server instance (not supported), a hot standby, or zero-downtime upgrades. A reset has downtime by design.
- Alert delivery. Alerts appear in the application; nothing is sent anywhere.
- Image scanning, signing and a software bill of materials. `docs/THIRD_PARTY_NOTICES.md` lists package licenses; it is not a vulnerability scan.

## Checks to run once Docker is available (for the command-only form: not run)

1. `docker build -t purposegovgate .` completes.
2. Start the server with `NODE_ENV=production` and an `http://` origin: it must refuse and name `PUBLIC_ORIGINS`.
3. Start it with an `https://` origin and a reachable database: `GET /healthz` answers on the published port, and `docker exec` shows uid 10001.
4. `docker run --rm purposegovgate sh -c 'ls -a /app && ls /app/apps/server'` shows no `.env`, no `.local` and no `test` directory. (With no `ENTRYPOINT`, `sh -c` is a plain command; no `--entrypoint` override is needed.)
5. `docker run --rm ... purposegovgate tsx apps/agent/src/index.ts` starts the agent. Then check whether a `docker stop` of the agent and of the server ends each process through its SIGTERM handler. The `CMD` is in exec form (no `/bin/sh -c` wrapper), but whether the signal reaches the program through `tsx` has not been observed.
