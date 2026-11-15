import type { ModelMessage } from '@pgg/core';
import { assertNoGovernedTransaction } from '../db/tx';
// The ONE place the server talks to a model provider (R32). Plain `fetch`, redirects are errors, an AbortController timeout equal to the model
// timeout, no retry wrapper of any kind, and an assertion that no governed transaction is open on this async path (R32.3, R32.5).
// This module imports nothing from the release, reconciliation or sweeper code, and a lint rule forbids those from importing it (R32.14).
/**
 * What one dispatch attempt turned out to be (design 6.1, D2). The adapter never throws: every outcome maps to exactly one class, and when in
 * doubt it chooses UNKNOWN. UNKNOWN carries a short non-sensitive cause label only, never a provider body.
 */
export type AdapterOutcome =
  | { kind: 'COMPLETED'; text: string }
  | { kind: 'FAILED'; failure: 'MALFORMED_PROVIDER_RESPONSE' | 'PROVIDER_REJECTED' }
  | { kind: 'UNKNOWN'; cause: string };
export interface ModelAdapter {
  /** Identifies the provider kind in evidence ("fake" or "http"). Never an endpoint or a credential. */
  readonly kind: string;
  /** Makes at most ONE outbound request. Never retries. */
  complete(messages: ModelMessage[]): Promise<AdapterOutcome>;
}
export interface HttpAdapterOptions {
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  /** Test seam for the abort timer (plain dependency injection): lets a test fire the timeout without waiting. Default: setTimeout. */
  startTimer?: (fn: () => void, ms: number) => () => void;
}
/** The statuses a provider uses to say "I did not process this" (design 6.1). */
const DEFINITE_REJECTION = new Set([400, 401, 403, 404, 413, 415, 422]);
const MAX_BODY = 1_000_000;
/** The documented provider error format of the supported (OpenAI-compatible) chat completions API: `{ "error": { "message": string } }`. */
function isProviderErrorBody(text: string): boolean {
  try {
    const j = JSON.parse(text) as { error?: { message?: unknown } };
    return typeof j?.error?.message === 'string';
  } catch {
    return false;
  }
}
function completionText(text: string): string | null {
  try {
    const j = JSON.parse(text) as { choices?: { message?: { content?: unknown } }[] };
    const c = j?.choices?.[0]?.message?.content;
    return typeof c === 'string' && c.trim().length > 0 ? c : null;
  } catch {
    return null;
  }
}
export function createHttpAdapter(opts: HttpAdapterOptions): ModelAdapter {
  const doFetch = opts.fetchImpl ?? fetch;
  const startTimer = opts.startTimer ?? ((fn, ms) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  });
  const url = `${opts.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  return {
    kind: 'http',
    async complete(messages) {
      assertNoGovernedTransaction(); // R32.3: no database transaction may be open across a provider call
      const ctl = new AbortController();
      const stop = startTimer(() => ctl.abort(), opts.timeoutMs);
      try {
        let res: Response;
        try {
          res = await doFetch(url, {
            method: 'POST',
            redirect: 'error', // a redirect is never followed, so the credential can never travel to another host
            signal: ctl.signal,
            headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
            body: JSON.stringify({ model: opts.model, messages, temperature: 0, max_tokens: 600 }),
          });
        } catch (err) {
          const name = (err as { name?: string })?.name;
          return { kind: 'UNKNOWN', cause: name === 'AbortError' || ctl.signal.aborted ? 'TIMEOUT' : 'TRANSPORT' }; // DNS, connect, TLS, reset, redirect: all ambiguous
        }
        let text: string;
        try {
          text = await res.text();
        } catch (err) {
          return { kind: 'UNKNOWN', cause: (err as { name?: string })?.name === 'AbortError' || ctl.signal.aborted ? 'TIMEOUT' : 'TRUNCATED_BODY' };
        }
        if (res.status >= 200 && res.status < 300) {
          if (text.length > MAX_BODY) return { kind: 'FAILED', failure: 'MALFORMED_PROVIDER_RESPONSE' };
          const out = completionText(text);
          return out === null ? { kind: 'FAILED', failure: 'MALFORMED_PROVIDER_RESPONSE' } : { kind: 'COMPLETED', text: out };
        }
        if (DEFINITE_REJECTION.has(res.status)) {
          return isProviderErrorBody(text) ? { kind: 'FAILED', failure: 'PROVIDER_REJECTED' } : { kind: 'UNKNOWN', cause: 'GATEWAY_4XX' };
        }
        if (res.status >= 300 && res.status < 400) return { kind: 'UNKNOWN', cause: 'REDIRECT' };
        return { kind: 'UNKNOWN', cause: `HTTP_${res.status}` }; // 408, 409, 429, 5xx and anything unlisted
      } finally {
        stop();
      }
    },
  };
}
