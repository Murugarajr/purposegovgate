# PurposeGovGate: one image, two programs (the server and the agent), plus the operator command line run as a one-off container.
# Checked statically by apps/server/test/unit/dockerfile.test.ts. The earlier ENTRYPOINT form was built and run once (V-01, commit 48d5022); this
# CMD-only form has NOT been built or run. See docs/DEPLOY.md.
#
# There is no ENTRYPOINT: the default command below is the whole command, so any command given at start (docker run, a hosting platform's
# "Docker command", a one-off job's start command) replaces it completely and must name the runtime itself:
#   docker build -t purposegovgate .
#   docker run ... purposegovgate                                     # the server (the default command)
#   docker run ... purposegovgate tsx apps/agent/src/index.ts         # the agent
#   docker run --rm ... purposegovgate tsx apps/server/src/operator.ts reset status      # the operator command line (see docs/RESET.md)
#
# No secret is in the image: nothing is copied from .env (see .dockerignore), and no ENV or ARG below holds a credential. Every credential comes from the host's secret store at start.
# Every package of this repository is `noEmit` and runs through tsx, so the image keeps that runtime and installs the same tsx version that package-lock.json pins. No build system is changed for Docker.
ARG NODE_IMAGE=node:22-bookworm-slim
ARG TSX_VERSION=4.23.15

# ---- build: install everything and build the web application --------------------------------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/agent/package.json apps/agent/package.json
COPY apps/mcp/package.json apps/mcp/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/core/package.json packages/core/package.json
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/web apps/web
RUN npm run build -w @pgg/web

# ---- runtime: production dependencies, the sources the server and the agent run, the built web application -------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ARG TSX_VERSION
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/agent/package.json apps/agent/package.json
COPY apps/mcp/package.json apps/mcp/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/core/package.json packages/core/package.json
RUN npm ci --omit=dev --no-audit --no-fund && npm install --global --no-audit --no-fund "tsx@${TSX_VERSION}" && npm cache clean --force
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/server apps/server
COPY apps/agent apps/agent
COPY config config
COPY db db
COPY --from=build /app/apps/web/dist apps/web/dist
# The code is owned by root and read-only to the application user. tsx needs a writable temporary directory (run with --read-only --tmpfs /tmp).
RUN groupadd --system --gid 10001 pgg && useradd --system --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin pgg
USER 10001:10001
# The server listens on SERVER_PORT (default 4000), the agent on AGENT_PORT (default 4100). Bind addresses are set at start (SERVER_HOST, AGENT_HOST): the defaults are loopback.
EXPOSE 4000 4100
# With NODE_ENV=production the server refuses to start unless PUBLIC_ORIGINS are https origins and cookies are secure (R9.9).
CMD ["tsx", "apps/server/src/index.ts"]
