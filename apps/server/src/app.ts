import { existsSync } from 'node:fs';
import path from 'node:path';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from './config/env';
import type { Db } from './db/pool';
import type { IntakeDeps } from './intake/intake';
import { createLogger } from './logger';
import { createModelAdapter } from './model';
import { gatewayRoutes } from './routes/gateway';
import { humanRoutes } from './routes/human';
import { readRoutes } from './routes/read';
import type { LoginThrottle } from './security/login-throttle';
import { createTimingSink } from './timing';

declare module 'fastify' {
  interface FastifyInstance {
    /** The routes Fastify registered, as `{ method, url }`. For tests of the route table. */
    registeredRoutes: () => { method: string; url: string }[];
  }
}
export interface AppDeps extends Pick<IntakeDeps, 'evaluate' | 'readFixture' | 'recheckMs' | 'clock' | 'model' | 'timing'> {
  config: AppConfig;
  db: Db;
  /** Tests capture operational logs here to prove nothing sensitive is logged. */
  logStream?: NodeJS.WritableStream;
  logLevel?: string;
  fetchImpl?: typeof fetch;
  /** Test seam: the login failure store (L1). A fresh one per server otherwise. */
  loginThrottle?: LoginThrottle;
  /** True while the heartbeat is fenced: state-changing requests get 503 `server_fenced`. `/healthz` is not affected. Absent means never fenced. */
  isFenced?: () => boolean;
}

export async function buildServer(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db } = deps;
  const app = Fastify({
    loggerInstance: createLogger(deps.logLevel ?? 'info', deps.logStream),
    bodyLimit: 64 * 1024, // oversized bodies are rejected before evaluation (R10.3)
    trustProxy: false,
  }) as unknown as FastifyInstance;

  // The registered route table, for the O-03 test that no reset, maintenance or audit-mutation route exists and that every read route is GET (R29.5, R22.2). It is a record of
  // what Fastify registered; nothing reads it at run time.
  const routeTable: { method: string; url: string }[] = [];
  app.addHook('onRoute', (r) => {
    for (const method of Array.isArray(r.method) ? r.method : [r.method]) routeTable.push({ method, url: r.url });
  });
  app.decorate('registeredRoutes', () => routeTable.map((x) => ({ ...x })));
  await app.register(cookie);

  app.addHook('onSend', async (req, reply, payload) => {
    reply
      .header('Content-Security-Policy', "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer');
    if (config.secureCookies) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    return payload;
  });

  // Structured errors only: no stack traces, no echoed input.
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    if (status >= 500) req.log.error({ err }, 'unhandled error');
    const error =
      err.code === 'FST_ERR_CTP_BODY_TOO_LARGE'
        ? 'payload_too_large'
        : status === 415
          ? 'unsupported_media_type'
          : status === 400
            ? 'malformed_request'
            : status >= 500
              ? 'internal_error'
              : 'request_error';
    return reply.code(status).send({ error, requestId: req.id });
  });

  app.get('/healthz', async () => ({ ok: true }));

  // The provider is chosen here, by server configuration only (the deterministic fake unless a live endpoint is configured). No request can select it.
  const model = deps.model ?? createModelAdapter(config);
  // Step timings for a performance run: only when PGG_TIMING_LOG names a file (or a test injects a sink). No route reads them.
  const timing = deps.timing ?? (config.timingLog ? createTimingSink(config.timingLog) : undefined);
  if (timing && !deps.timing) app.addHook('onClose', async () => timing.close());
  const intake: IntakeDeps = { db, config, evaluate: deps.evaluate, readFixture: deps.readFixture, recheckMs: deps.recheckMs, clock: deps.clock, model, timing };
  const execute = { db, config, evaluate: deps.evaluate, recheckMs: deps.recheckMs, clock: deps.clock, model };
  const isFenced = deps.isFenced ?? (() => false);
  await app.register(gatewayRoutes, { prefix: '/gw/v1', db, config, intake, execute, isFenced });
  await app.register(humanRoutes, {
    prefix: '/api/v1',
    db,
    config,
    fetchImpl: deps.fetchImpl ?? fetch,
    clock: deps.clock,
    evaluate: deps.evaluate,
    loginThrottle: deps.loginThrottle,
    isFenced,
  });
  // The read-only API for the MCP server (GET only, token authenticated, task 23). Its own plugin: it never shares the session hook or the cookie rules of the human routes.
  await app.register(readRoutes, { prefix: '/api/v1/read', db, config, clock: deps.clock });

  // The built single-page app, when present. It contains no secrets (R17.1).
  const webRoot = config.webRoot ? path.resolve(config.webRoot) : null;
  if (webRoot && existsSync(path.join(webRoot, 'index.html'))) {
    await app.register(fastifyStatic, { root: webRoot, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/gw/')) {
        return reply.header('Cache-Control', 'no-store').sendFile('index.html');
      }
      return reply.code(404).send({ error: 'not_found' });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not_found' }));
  }
  return app;
}
