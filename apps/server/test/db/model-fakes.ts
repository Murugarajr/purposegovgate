// TEST-ONLY scripted model providers and a local HTTP provider server (S4 amendment D6). Nothing under src/ may import this file. The deterministic default
// fake lives in src/model/fake.ts and has no scripting surface; everything that scripts a delay, a gate, a failure or a crash lives here.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ModelMessage } from '@pgg/core';
import type { AdapterOutcome, ModelAdapter } from '../../src/model/adapter';
export interface Behaviour {
  outcome?: AdapterOutcome;
  /** The call does not return until this settles (a deterministic gate; no timer). */
  holdUntil?: Promise<void>;
  /** Throws inside the call (a provider module bug), to prove nothing is recorded as a result. */
  throws?: Error;
}
export const DRAFT_TEXT = 'Hello, thank you for contacting us. A member of our support team will review your message and reply to you shortly.';
export interface ScriptedProvider extends ModelAdapter {
  /** Every call, with the messages it carried. A retrieval must never add one (R32.14). */
  readonly calls: number;
  readonly received: ModelMessage[][];
  /** Resolves when the n-th call (1-based) has been made, so a test waits for the provider call itself, never for time. */
  reached: (n?: number) => Promise<void>;
  script: Behaviour[];
}
export function scriptedProvider(script: Behaviour[] = []): ScriptedProvider {
  const received: ModelMessage[][] = [];
  const waiters: { n: number; resolve: () => void }[] = [];
  const p: ScriptedProvider = {
    kind: 'scripted',
    script,
    received,
    get calls() {
      return received.length;
    },
    reached: (n = 1) => (received.length >= n ? Promise.resolve() : new Promise<void>((resolve) => waiters.push({ n, resolve }))),
    async complete(messages) {
      received.push(messages);
      for (const w of waiters.filter((x) => x.n <= received.length)) w.resolve();
      const b = script.shift() ?? { outcome: { kind: 'COMPLETED', text: DRAFT_TEXT } };
      if (b.holdUntil) await b.holdUntil;
      if (b.throws) throw b.throws;
      return b.outcome ?? { kind: 'COMPLETED', text: DRAFT_TEXT };
    },
  };
  return p;
}
export const gate = () => {
  let open!: () => void;
  const promise = new Promise<void>((r) => { open = r; });
  return { promise, open };
};
export interface ProviderServer {
  url: string;
  /** Requests received, with the body text and selected headers. */
  requests: { path: string; body: string; authorization: string | undefined }[];
  /** How the next request is answered. */
  next: (handler: (req: IncomingMessage, res: ServerResponse, body: string) => void) => void;
  close: () => Promise<void>;
}
/** A real local HTTP server on a loopback ephemeral port, so the real adapter code path (fetch, abort, redirect: error) is exercised. No external network. */
export async function startProviderServer(): Promise<ProviderServer> {
  const handlers: ((req: IncomingMessage, res: ServerResponse, body: string) => void)[] = [];
  const requests: ProviderServer['requests'] = [];
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      requests.push({ path: req.url ?? '', body, authorization: req.headers.authorization });
      const h = handlers.shift();
      if (h) h(req, res, body);
      else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: DRAFT_TEXT } }] }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    next: (h) => void handlers.push(h),
    close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}
