// The only network code in apps/mcp: GET requests to ONE configured API origin, carrying the read token. It has no database, no provider and no write route.
//  - The destination is fixed at start-up from PGG_API_URL. A call can only name a path under /api/v1/read/ on that origin.
//  - A redirect is never followed (`redirect: 'error'`): following one could send the credential to another host. It is reported and the credential is not forwarded.
//  - Plain http is accepted only for a loopback host. Anything else needs https.
//  - Error messages are fixed text. They never contain the token, a header or a response body.
export type ApiErrorKind = 'CONFIG' | 'DESTINATION' | 'REDIRECT' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'BAD_REQUEST' | 'SERVER' | 'NETWORK' | 'TOO_LARGE' | 'BAD_RESPONSE';
export class ApiError extends Error {
  constructor(readonly kind: ApiErrorKind, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}
export const TOKEN_PATTERN = /^pggr_[A-Za-z0-9_-]{43}$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
/** Validates PGG_API_URL: http(s) only, no credentials, query or fragment, no path, and https unless the host is loopback. Returns the origin. */
export function parseApiOrigin(raw: string | undefined): string {
  if (!raw) throw new ApiError('CONFIG', 'PGG_API_URL is required (the origin of the PurposeGovGate server, for example http://127.0.0.1:4000).');
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ApiError('CONFIG', 'PGG_API_URL is not a valid URL.');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ApiError('CONFIG', 'PGG_API_URL must be an http or https URL.');
  if (u.username || u.password) throw new ApiError('CONFIG', 'PGG_API_URL must not contain credentials.');
  if (u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) throw new ApiError('CONFIG', 'PGG_API_URL must be an origin only: no path, query or fragment.');
  if (u.protocol === 'http:' && !LOOPBACK.has(u.hostname)) throw new ApiError('CONFIG', 'PGG_API_URL must use https unless the host is loopback, so the token is never sent in clear text across a network.');
  return u.origin;
}
export function checkToken(raw: string | undefined): string {
  if (!raw) throw new ApiError('CONFIG', 'PGG_MCP_TOKEN is required (a read token issued by the operator).');
  if (!TOKEN_PATTERN.test(raw)) throw new ApiError('CONFIG', 'PGG_MCP_TOKEN is not a PurposeGovGate read token.'); // never echoes the value
  return raw;
}
export interface ReadClientOptions {
  baseUrl: string | undefined;
  token: string | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}
export interface ReadClient {
  /** The one origin this client will ever talk to. */
  readonly origin: string;
  get(path: string, query?: Record<string, string | number | undefined>): Promise<unknown>;
}
const PATH = /^\/api\/v1\/read\/[A-Za-z0-9\-_/]*$/;
export function createReadClient(opts: ReadClientOptions): ReadClient {
  const origin = parseApiOrigin(opts.baseUrl);
  const token = checkToken(opts.token);
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const maxBytes = opts.maxBytes ?? 1_000_000;
  return {
    origin,
    async get(path, query = {}) {
      if (!PATH.test(path) || path.includes('//') || path.includes('..')) throw new ApiError('DESTINATION', 'The request path is not a read API path.');
      const url = new URL(path, origin);
      if (url.origin !== origin) throw new ApiError('DESTINATION', 'The request would leave the configured API origin.');
      for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
      let res: Response;
      try {
        res = await doFetch(url, { method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
      } catch (err) {
        // A redirect surfaces as a TypeError from fetch with `redirect: 'error'`. Fixed text: the error object is not copied.
        if (err instanceof TypeError && /redirect/i.test(String((err as { cause?: unknown }).cause ?? err.message))) throw new ApiError('REDIRECT', 'The server answered with a redirect. It was not followed and the token was not forwarded.');
        throw new ApiError('NETWORK', 'The PurposeGovGate server could not be reached.');
      }
      if (res.status >= 300 && res.status < 400) throw new ApiError('REDIRECT', 'The server answered with a redirect. It was not followed and the token was not forwarded.');
      const declared = Number(res.headers.get('content-length') ?? 0);
      if (declared > maxBytes) throw new ApiError('TOO_LARGE', 'The response is larger than the limit.');
      const text = await res.text();
      if (text.length > maxBytes) throw new ApiError('TOO_LARGE', 'The response is larger than the limit.');
      if (res.status === 401) throw new ApiError('UNAUTHORIZED', 'The token was not accepted (it may be expired or revoked, or the account may be inactive).');
      if (res.status === 403) throw new ApiError('FORBIDDEN', 'The token does not carry the scope this tool needs.');
      if (res.status === 404) throw new ApiError('NOT_FOUND', 'Not found, or not visible to this account.');
      if (res.status === 400) throw new ApiError('BAD_REQUEST', 'The server rejected the input.');
      if (res.status !== 200) throw new ApiError('SERVER', 'The server could not answer.');
      try {
        return JSON.parse(text);
      } catch {
        throw new ApiError('BAD_RESPONSE', 'The server answer was not JSON.');
      }
    },
  };
}
