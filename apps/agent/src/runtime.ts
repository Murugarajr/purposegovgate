import { randomUUID } from 'node:crypto';
import { uuidv7 } from '@pgg/core';
import type { Catalog } from './catalog';
import { GatewayTransportError, type GatewayClient, type GatewayReply } from './gateway-client';
import { intentFingerprint, routeIntent, type Intent } from './intents';

export interface TurnInput {
  message: string;
  /** Opaque to the agent: it is forwarded to the Gateway and never inspected, logged or returned. */
  requesterRef: string;
  generation: string;
}

export type TurnOutcome = 'COMPLETED' | 'DENIED' | 'INCOMPLETE' | 'UNCONFIRMED' | 'ERROR' | 'NO_ACTION';

export interface TurnResult {
  reply: string;
  outcome: TurnOutcome;
  action?: { requestId: string; decision: string | null; status: string; primaryReasonCode: string | null; replay: boolean };
  records?: Record<string, unknown>[];
}

export interface RuntimeOptions {
  gateway: Pick<GatewayClient, 'submit' | 'statusByKey'>;
  catalog: Catalog;
  /** Pause between attempts. Tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxAttempts?: number;
  /** How long an unresolved key is remembered so a repeat of the same intent resolves the original request. */
  pendingTtlMs?: number;
}

const DEFAULT_SLEEP = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Pending {
  key: string;
  correlationId: string;
  timestamp: string;
  expires: number;
}

/**
 * The SupportRefundAgent v1.0 runtime (S1: read and deny paths only). Deterministic and local. It holds no database
 * access and acts only through the Gateway.
 *
 * Idempotency: each intended operation gets one UUIDv7 key. The key is reused for every retry of that operation, and is
 * forgotten only once the outcome is known. After a timeout or a 5xx the agent asks for the status by key first. It
 * resubmits (with the same key) only when the Gateway confirms it never recorded the request.
 */
export class AgentRuntime {
  private readonly pending = new Map<string, Pending>();
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly maxAttempts: number;
  private readonly ttl: number;

  constructor(private readonly opts: RuntimeOptions) {
    this.sleep = opts.sleep ?? DEFAULT_SLEEP;
    this.now = opts.now ?? Date.now;
    this.maxAttempts = opts.maxAttempts ?? 3;
    this.ttl = opts.pendingTtlMs ?? 15 * 60_000;
  }

  /** Number of operations whose outcome is still unknown (for tests and diagnostics). */
  get unresolvedCount(): number {
    return this.pending.size;
  }

  async handleTurn(input: TurnInput): Promise<TurnResult> {
    const intent = routeIntent(input.message);
    switch (intent.kind) {
      case 'REFUND':
        return {
          outcome: 'NO_ACTION',
          reply: 'Refund requests need human approval, which arrives in a later slice of this build. I have not sent anything.',
        };
      case 'UNKNOWN':
        return {
          outcome: 'NO_ACTION',
          reply: 'I can look up a support ticket (for example "Answer ticket TCK-1042") or try an HR record lookup to see a denial.',
        };
      default:
        return this.govern(intent, input);
    }
  }

  private buildBody(intent: Exclude<Intent, { kind: 'REFUND' | 'UNKNOWN' }>, p: Pending, generation: string) {
    const c = this.opts.catalog;
    const hr = intent.kind === 'HR_LOOKUP';
    const dataset = c.datasets[hr ? 'hr_records_demo' : 'support_tickets_demo'];
    if (!dataset) throw new Error('catalog is missing a dataset');
    return {
      agent_version: c.agentVersion,
      action_type: 'DATA_ACCESS',
      resource_type: 'DATASET',
      resource_id: dataset.id,
      resource_version: dataset.version,
      operation: 'READ',
      requested_fields: hr ? ['department'] : ['ticket_id', 'subject', 'status', 'summary'],
      declared_purpose: c.approvedPurpose,
      environment: c.environment,
      params: intent.recordId ? { recordId: intent.recordId } : {},
      idempotency_key: p.key,
      environment_generation: generation,
      correlation_id: p.correlationId,
      request_timestamp: p.timestamp,
    };
  }

  private async govern(intent: Exclude<Intent, { kind: 'REFUND' | 'UNKNOWN' }>, input: TurnInput): Promise<TurnResult> {
    const fp = intentFingerprint(intent, input.generation);
    this.sweep();
    let p = this.pending.get(fp);
    if (!p) {
      p = {
        key: uuidv7().replaceAll('-', ''),
        correlationId: randomUUID(),
        timestamp: new Date(this.now()).toISOString(),
        expires: this.now() + this.ttl,
      };
      this.pending.set(fp, p);
    }
    const body = this.buildBody(intent, p, input.generation);
    const gw = this.opts.gateway;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      let reply: GatewayReply | null = null;
      try {
        reply = await gw.submit(body, input.requesterRef);
      } catch (err) {
        if (!(err instanceof GatewayTransportError)) throw err;
      }

      if (reply && reply.status === 200) return this.finish(fp, intent, reply.json, false);
      if (reply && reply.status >= 400 && reply.status < 500 && !isInProgress(reply)) {
        return this.finish(fp, intent, reply.json, false, reply.status);
      }

      // Transport failure, 5xx, or ACTION_IN_PROGRESS: ask what happened before doing anything else.
      await this.sleep(150 * attempt);
      let status: GatewayReply | null = null;
      try {
        status = await gw.statusByKey(p.key, input.requesterRef);
      } catch (err) {
        if (!(err instanceof GatewayTransportError)) throw err;
      }
      if (status?.status === 200) return this.finish(fp, intent, status.json, true);
      if (status?.status === 404) continue; // the Gateway never recorded it: resubmitting with the same key is safe
      if (status && status.status >= 400 && status.status < 500) return this.finish(fp, intent, status.json, false, status.status);
      break; // the status lookup failed too: the outcome stays unknown
    }
    // Keep the key so a repeat of this same intent resolves the original request instead of creating another.
    return {
      outcome: 'UNCONFIRMED',
      reply: 'I could not confirm whether that request was recorded. Please try again in a moment; it will not be duplicated.',
    };
  }

  private finish(fp: string, intent: Intent, json: any, resolvedByStatus: boolean, httpStatus = 200): TurnResult {
    this.pending.delete(fp); // the outcome is known
    if (httpStatus !== 200 || !json || typeof json.status !== 'string') {
      const code = typeof json?.error === 'string' ? json.error : `HTTP_${httpStatus}`;
      return { outcome: 'ERROR', reply: `The governance gateway rejected the request (${code}). Nothing was executed.` };
    }
    const action = {
      requestId: String(json.request_id),
      decision: (json.decision as string | null) ?? null,
      status: json.status as string,
      primaryReasonCode: (json.primary_reason_code as string | null) ?? null,
      replay: Boolean(json.replay) || resolvedByStatus,
    };
    const explanation = typeof json.explanation === 'string' ? json.explanation : '';
    if (json.status === 'EXECUTED') {
      const records = Array.isArray(json.records) ? (json.records as Record<string, unknown>[]) : undefined;
      if (!records) {
        return {
          outcome: 'COMPLETED',
          action,
          reply: 'That read was already completed, and the result is not delivered a second time. Ask again to run a new governed read.',
        };
      }
      return {
        outcome: 'COMPLETED',
        action,
        records,
        reply: records.length === 0 ? 'The read was allowed and returned no records.' : `Allowed. Here ${records.length === 1 ? 'is the record' : `are ${records.length} records`}.`,
      };
    }
    const outcome: TurnOutcome = json.status === 'DENIED' ? 'DENIED' : json.status === 'INCOMPLETE' ? 'INCOMPLETE' : 'ERROR';
    return { outcome, action, reply: explanation || 'The request was not completed.' };
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, v] of this.pending) if (v.expires <= t) this.pending.delete(k);
  }
}

const isInProgress = (r: GatewayReply) => r.status === 409 && r.json?.error === 'ACTION_IN_PROGRESS';
