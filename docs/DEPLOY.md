# Deployment runbook: one host, nothing provisioned

**Status.** This describes how the container image is meant to be used. **The image has not been built or run** (S6 task 29): no `docker build`, no container start, no hosting account, no certificate and no DNS name exist. What was checked is static: `apps/server/test/unit/dockerfile.test.ts` reads the `Dockerfile` and `.dockerignore` and checks that no credential is baked in or sent to the build, the runtime user is not root, the pinned `tsx` matches `package-lock.json`, and every copied file is in the build context. Nothing here has been provisioned, and anything that provisions something needs the owner's explicit approval.

## Shape

One `server` process, one `agent` process, and PostgreSQL, on one host or a private network. A second live server is refused at startup (`process_heartbeats`, design 8.7) unless the environment is in MAINTENANCE. A reverse proxy in front terminates HTTPS. Browsers talk to the server, the server talks to the agent and the database, and the agent talks to the server's Gateway. The operator command line runs as a separate, short-lived container on the host.

```
browser --HTTPS--> reverse proxy --> server (SERVER_PORT 4000) --> PostgreSQL
                                        ^
                                        |  Gateway, integration key
                                     agent (AGENT_PORT 4100)
operator (host shell) --> one-off container --> PostgreSQL
```

## The image

One image, three uses. The default command is the server. The `tsx` runtime is kept, because every package of this repository runs from TypeScript source; the image installs the exact `tsx` version the lock file pins, and no build system is changed for Docker.

```bash
docker build -t purposegovgate .                                   # NOT RUN in S6
docker run ... purposegovgate                                      # server
docker run ... purposegovgate apps/agent/src/index.ts              # agent
docker run --rm ... purposegovgate apps/server/src/operator.ts reset status      # operator command line
```

The base image is `node:22-bookworm-slim` (the major of `.nvmrc`; glibc, which the `argon2` prebuilt binary needs). The tag is not pinned to a digest. Before a real deployment, resolve it once (`docker buildx imagetools inspect node:22-bookworm-slim`) and build with `--build-arg NODE_IMAGE=node:22-bookworm-slim@sha256:<digest>`.

The code in the image is owned by root and read-only to the application user (uid 10001). Start containers with `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges`. `tsx` needs the temporary directory.

## Secrets

No secret is in the image, in the build context, or in any file of this repository. They come from the host's secret store when a container starts, as environment variables. Give each process only what it needs:

| Process | Variables | Never |
|---|---|---|
| server | `PGG_DB_HOST`, `PGG_DB_PORT`, `PGG_DB_NAME`, `PGG_APP_PASSWORD`, `DIGEST_KEY`, `SESSION_SECRET`, `REQUESTER_HANDLE_SECRET`, `AGENT_INBOUND_KEY`, `AGENT_URL`, `PUBLIC_ORIGINS` (https only), `SERVER_HOST`, `NODE_ENV=production` | the owner or operator database password, `INTEGRATION_KEY`, `SEED_PASSWORD_*` |
| agent | `INTEGRATION_KEY`, `AGENT_INBOUND_KEY`, `GATEWAY_URL`, `AGENT_HOST` | any database password |
| operator, one-off | `PGG_OPERATOR_DB_PASSWORD`, `PGG_OPERATOR_ID`, `PGG_DB_*` | the application password |
| teardown, one-off | the operator variables, plus `PGG_OWNER_PASSWORD`, `INTEGRATION_KEY`, `SEED_PASSWORD_*`, `PGG_RESET_ALLOWED_DATABASES`, and the seed file mounted read-only | |

The server and the agent therefore cannot run any DDL. Generate each value at random (`npm run gen:secrets` does this for a local development `.env`), keep them out of shell history, and rotate any value that has been pasted somewhere shared. If a `.env` file is used on the host at all, it is outside the repository, mode 0600, and read only by the start script.

## HTTPS

With `NODE_ENV=production` the server refuses to start unless every origin in `PUBLIC_ORIGINS` is an `https://` origin and cookies are secure (R9.9). That check is the whole of the HTTPS enforcement in the code; the certificate, the redirect from HTTP, the TLS settings and the proxy are the host's job. The server does not trust `X-Forwarded-*` headers (`trustProxy` is off), so a proxy cannot change what it sees; log lines show the proxy's address. Bind the server to a private interface (`SERVER_HOST`), and publish the port only to the proxy.

## Database and first start

PostgreSQL must already exist, with a database owned by `pgg_owner`, and `pgg_owner` must be allowed to create roles (migration `0001` creates `pgg_app` and `pgg_operator`; the local development cluster makes `pgg_owner` a superuser). Their passwords are set from `PGG_APP_PASSWORD` and `PGG_OPERATOR_DB_PASSWORD` when migrations run, so the first one-off container below needs those two as well as the owner password.

```bash
# one-off, with the owner credential:
docker run --rm --env-file <(secret-store-export owner) purposegovgate apps/server/src/db/migrate-cli.ts up
# one-off, with the operator credential and the seed secrets, to load the synthetic demonstration data:
docker run --rm --env-file <(secret-store-export seed) purposegovgate apps/server/src/operator.ts seed --config config/governance.seed.json
```

(`secret-store-export` stands for whatever your secret store provides; it is not a tool in this repository.) The data is synthetic. The seeded integration is labelled demonstration data with a recorded vendor, version and owner (EX-1, see the README).

## Operator access

Every operator action is a command run on the host with a named `PGG_OPERATOR_ID`, in a one-off container that is not attached to any published port. There is no HTTP route for reset, maintenance, teardown or token issue. The reset runbook is `docs/RESET.md`. Evidence exports go to a directory you mount from outside the image, for example `-v /var/pgg-exports:/exports` (mode 0700, owned by uid 10001), and are handled as that runbook says.

## Health

`GET /healthz` on the server port returns `{"ok":true}` and checks nothing else. The image defines no `HEALTHCHECK`, because the server and the agent differ; define one in the host's service definition for the server.

## What this does not cover

- Provisioning: hosts, accounts, networks, DNS, certificates, a managed database. None exists.
- Backups. The database holds the audit history; back it up with the host's tools. A reset export is a redacted summary, not a backup.
- More than one server instance (not supported), a hot standby, or zero-downtime upgrades. A reset has downtime by design.
- Alert delivery. Alerts appear in the application; nothing is sent anywhere.
- Image scanning, signing and a software bill of materials. `docs/THIRD_PARTY_NOTICES.md` lists package licenses; it is not a vulnerability scan.

## Checks to run once Docker is available (not run in S6)

1. `docker build -t purposegovgate .` completes.
2. Start the server with `NODE_ENV=production` and an `http://` origin: it must refuse and name `PUBLIC_ORIGINS`.
3. Start it with an `https://` origin and a reachable database: `GET /healthz` answers on the published port, and `docker exec` shows uid 10001.
4. `docker run --rm --entrypoint sh purposegovgate -c 'ls -a /app && ls /app/apps/server'` shows no `.env`, no `.local` and no `test` directory.
