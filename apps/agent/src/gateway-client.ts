export interface GatewayReply {
  status: number;
  json: any;
}

/** The request never produced a usable HTTP response (network error or timeout). The outcome is unknown. */
export class GatewayTransportError extends Error {
  constructor(readonly reason: 'timeout' | 'network') {
    super(`gateway call failed: ${reason}`);
    this.name = 'GatewayTransportError';
  }
}

export interface GatewayClientOptions {
  baseUrl: string;
  integrationKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Thin client for the governance Gateway. The integration key lives only here, on the server side of the system. */
export class GatewayClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  constructor(private readonly opts: GatewayClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 8000;
  }

  private async call(path: string, init: { method: 'GET' | 'POST'; body?: unknown; requesterRef: string }): Promise<GatewayReply> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.opts.baseUrl}${path}`, {
        method: init.method,
        headers: {
          authorization: `Bearer ${this.opts.integrationKey}`,
          'x-pgg-requester-session': init.requesterRef,
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new GatewayTransportError((err as Error)?.name === 'TimeoutError' ? 'timeout' : 'network');
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      /* an empty or non-JSON body leaves json null */
    }
    return { status: res.status, json };
  }

  submit(body: unknown, requesterRef: string): Promise<GatewayReply> {
    return this.call('/gw/v1/actions', { method: 'POST', body, requesterRef });
  }

  /** The explicit execution attempt for an AUTHORIZED request. It carries no business parameters (the server uses the stored ones). */
  execute(requestId: string, requesterRef: string): Promise<GatewayReply> {
    return this.call(`/gw/v1/actions/${encodeURIComponent(requestId)}/execute`, { method: 'POST', body: {}, requesterRef });
  }

  /** An Output Release Request: returns the stored draft, fresh-rechecked, and never calls the model (R32.11, R32.14). */
  release(requestId: string, requesterRef: string): Promise<GatewayReply> {
    return this.call(`/gw/v1/actions/${encodeURIComponent(requestId)}/release`, { method: 'POST', body: {}, requesterRef });
  }
  statusByKey(idempotencyKey: string, requesterRef: string): Promise<GatewayReply> {
    return this.call(`/gw/v1/actions/by-key/${encodeURIComponent(idempotencyKey)}/status`, { method: 'GET', requesterRef });
  }
}
