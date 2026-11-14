import { randomUUID } from 'node:crypto';
import { uuidv7 } from '@pgg/core';
import type { Catalog } from './catalog';
import { GatewayTransportError, type GatewayClient, type GatewayReply } from './gateway-client';
import { formatGbp, intentFingerprint, routeIntent, type Intent } from './intents';

export interface TurnInput {
  message: string;
  /** Opaque to the agent: forwarded to the Gateway and never inspected, logged or returned. A fresh one arrives with every turn. */
  requesterRef: string;
  generation: string;
  /**
   * Server-derived correlation identifier for this requester, scoped to the generation and integration. It lets the agent find its
   * own pending operations across turns. It is NOT an authorization token (every call still carries the fresh reference above),
   * and it is never sent to the Gateway, so it cannot become part of any digest.
   */
  handle: string;
}

export type TurnOutcome = 'COMPLETED' | 'DENIED' | 'INCOMPLETE' | 'UNCONFIRMED' | 'ERROR' | 'NO_ACTION' | 'AWAITING_APPROVAL' | 'NEEDS_SELECTION' | 'NOT_RECOVERABLE' | 'NEEDS_INTENT';

export interface TurnResult {
  reply: string;
  outcome: TurnOutcome;
  action?: { requestId: string; decision: string | null; status: string; primaryReasonCode: string | null; replay: boolean };
  records?: Record<string, unknown>[];
  /** The redacted Operation Receipt exactly as the Gateway returned it. The agent never builds one. */
  receipt?: Record<string, unknown>;
}

export interface RuntimeOptions {
  gateway: Pick<GatewayClient, 'submit' | 'statusByKey' | 'execute'>;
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

/** One refund the agent has asked for and not yet seen finished. The original body is kept so a retry is byte-for-byte the same. */
interface PendingRefund {
  handle: string;
  generation: string;
  key: string;
  body: Record<string, unknown>;
  amountMinor: string;
  target: string;
  requestId?: string;
  createdAt: number;
  expires: number;
}

type Submitted = { kind: 'reply'; reply: GatewayReply; viaStatus: boolean } | { kind: 'unconfirmed' };

/**
 * The SupportRefundAgent v1.0 runtime. Deterministic and local. It holds no database access and acts only through the Gateway.
 *
 * Idempotency: each intended operation gets one UUIDv7 key, reused for every retry of that operation and forgotten only once the
 * outcome is known. After a timeout or a 5xx the agent asks for the status by key first, and resubmits (same key, same body) only
 * when the Gateway confirms it never recorded the request.
 *
 * Pending refunds (S2): each is keyed by requester handle + generation + its own key, never by requester alone, so several refunds
 * for one requester stay distinct. "Check my refund" with more than one candidate asks the user to choose and never guesses.
 */
export class AgentRuntime {
  private readonly pending = new Map<string, Pending>();
  private readonly refunds = new Map<string, PendingRefund>();
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly maxAttempts: number;
  private readonly ttl: number;

  constructor(private readonly opts: RuntimeOptions) {
    this.sleep = opts.sleep ?? DEFAULT_SLEEP;
    this.now = opts.now ?? Date.now;
    this.maxAttempts = opts.maxAttempts ?? 3;
    this.ttl = opts.pendingTtlMs ?? 24 * 3600_000;
  }

  /** Operations whose outcome is still unknown, and pending refunds (for tests and diagnostics). */
  get unresolvedCount(): number {
    return this.pending.size;
  }
  get pendingRefundCount(): number {
    return this.refunds.size;
  }

  async handleTurn(input: TurnInput): Promise<TurnResult> {
    this.sweep();
    const intent = routeIntent(input.message);
    switch (intent.kind) {
      case 'REFUND_NEEDS_DETAILS':
        return { outcome: 'NO_ACTION', reply: 'To ask for a refund I need the amount and the ticket, for example "Refund £12.50 for TCK-1042". I have not sent anything.' };
      case 'REFUND_REQUEST':
        return this.requestRefund(intent, input);
      case 'REFUND_CHECK':
        return this.checkRefund(intent, input);
      case 'REFUND_RETRY':
        return this.retryRefund(intent, input);
      case 'UNKNOWN':
        return { outcome: 'NO_ACTION', reply: 'I can look up a support ticket (for example "Answer ticket TCK-1042"), ask for a refund ("Refund £12.50 for TCK-1042"), check a refund ("Check my refund"), or try an HR record lookup to see a denial.' };
      default:
        return this.govern(intent, input);
    }
  }

  // ---------------------------------------------------------------------------------------------------------------------
  // shared: submit with status-before-resubmit, bounded attempts
  // ---------------------------------------------------------------------------------------------------------------------
  private async submitWithReconcile(body: Record<string, unknown>, key: string, ref: string): Promise<Submitted> {
    const gw = this.opts.gateway;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      let reply: GatewayReply | null = null;
      try {
        reply = await gw.submit(body, ref);
      } catch (err) {
        if (!(err instanceof GatewayTransportError)) throw err;
      }
      if (reply && reply.status === 200) return { kind: 'reply', reply, viaStatus: false };
      if (reply && reply.status >= 400 && reply.status < 500 && !isInProgress(reply)) return { kind: 'reply', reply, viaStatus: false };

      // Transport failure, 5xx, or ACTION_IN_PROGRESS: ask what happened before doing anything else.
      await this.sleep(150 * attempt);
      let status: GatewayReply | null = null;
      try {
        status = await gw.statusByKey(key, ref);
      } catch (err) {
        if (!(err instanceof GatewayTransportError)) throw err;
      }
      if (status?.status === 200) return { kind: 'reply', reply: status, viaStatus: true };
      if (status?.status === 404) continue; // the Gateway never recorded it: resubmitting the SAME key and body is safe
      if (status && status.status >= 400 && status.status < 500) return { kind: 'reply', reply: status, viaStatus: false };
      break; // the status lookup failed too: the outcome stays unknown
    }
    return { kind: 'unconfirmed' };
  }

  // ---------------------------------------------------------------------------------------------------------------------
  // reads and denials (S1)
  // ---------------------------------------------------------------------------------------------------------------------
  private buildBody(intent: Extract<Intent, { kind: 'TICKET_READ' | 'HR_LOOKUP' }>, p: Pending, generation: string) {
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

  private async govern(intent: Extract<Intent, { kind: 'TICKET_READ' | 'HR_LOOKUP' }>, input: TurnInput): Promise<TurnResult> {
    const fp = intentFingerprint(intent, input.generation, input.handle);
    let p = this.pending.get(fp);
    if (!p) {
      p = { key: newKey(), correlationId: randomUUID(), timestamp: new Date(this.now()).toISOString(), expires: this.now() + this.ttl };
      this.pending.set(fp, p);
    }
    const out = await this.submitWithReconcile(this.buildBody(intent, p, input.generation), p.key, input.requesterRef);
    if (out.kind === 'unconfirmed') return unconfirmed();
    this.pending.delete(fp); // the outcome is known
    return this.describe(out.reply.json, out.reply.status, out.viaStatus);
  }

  // ---------------------------------------------------------------------------------------------------------------------
  // refunds (S2)
  // ---------------------------------------------------------------------------------------------------------------------
  private refundId = (r: Pick<PendingRefund, 'generation' | 'handle' | 'key'>) => `${r.generation}|${r.handle}|${r.key}`;
  private mine(input: TurnInput): PendingRefund[] {
    return [...this.refunds.values()].filter((r) => r.generation === input.generation && r.handle === input.handle).sort((a, b) => a.createdAt - b.createdAt);
  }

  private async requestRefund(intent: Extract<Intent, { kind: 'REFUND_REQUEST' }>, input: TurnInput): Promise<TurnResult> {
    const c = this.opts.catalog;
    const tool = c.tools.refund_request_tool;
    if (!tool) throw new Error('catalog is missing the refund tool');

    // The same refund, still pending, is the same intended operation: resolve the original, never create a replacement.
    // Only an explicit "new", "another" or "separate" refund is a different operation, with its own key.
    const same = intent.explicitNew ? undefined : this.mine(input).find((r) => r.amountMinor === intent.amountMinor && r.target === intent.target);
    if (same) return this.progress(same, input.requesterRef, 'You already have this refund request in progress.');

    // No remembered operation matches, and the user did not say this is a new one. The agent cannot tell a first request from one
    // whose memory it lost (it has no database), and a request may already exist at the Gateway. So it creates nothing, generates
    // no key, sends nothing, and asks. Only an explicit "New refund ..." is new-operation intent.
    if (!intent.explicitNew) return this.askNewOrExisting(intent);

    const entry: PendingRefund = {
      handle: input.handle, generation: input.generation, key: newKey(), amountMinor: intent.amountMinor, target: intent.target,
      createdAt: this.now(), expires: this.now() + this.ttl,
      body: {
        agent_version: c.agentVersion, action_type: 'TOOL_INVOCATION', resource_type: 'TOOL', resource_id: tool.id, resource_version: tool.version,
        operation: tool.operation, requested_fields: [], declared_purpose: c.approvedPurpose, environment: c.environment,
        params: { amount_minor: intent.amountMinor, currency: intent.currency, target_id: intent.target },
        idempotency_key: '', environment_generation: input.generation, correlation_id: randomUUID(), request_timestamp: new Date(this.now()).toISOString(),
      },
    };
    entry.body.idempotency_key = entry.key;
    this.refunds.set(this.refundId(entry), entry);
    const out = await this.submitWithReconcile(entry.body, entry.key, input.requesterRef);
    if (out.kind === 'unconfirmed') return unconfirmed('I could not confirm whether the refund request was recorded. Say "check my refund" in a moment; it will not be duplicated.');
    const r = this.afterSubmit(entry, out.reply, out.viaStatus);
    return intent.explicitNew && r.outcome === 'AWAITING_APPROVAL' ? { ...r, reply: `This is a new, separate refund request. ${r.reply}` } : r;
  }

  /** Handles a Gateway reply to the refund submission (or to its status lookup). */
  private afterSubmit(entry: PendingRefund, reply: GatewayReply, viaStatus: boolean): TurnResult {
    const j = reply.json;
    const id = this.refundId(entry);
    if (reply.status !== 200 || !j || typeof j.status !== 'string') {
      this.refunds.delete(id);
      return this.describe(j, reply.status, viaStatus);
    }
    entry.requestId = String(j.request_id);
    if (j.status === 'AWAITING_APPROVAL') {
      return {
        outcome: 'AWAITING_APPROVAL', action: actionOf(j, viaStatus),
        reply: `Your refund request for ${formatGbp(entry.amountMinor)} on ${entry.target} needs approval from the Business Owner. I have not sent anything yet. Ask me to "check my refund" once it has been decided.`,
      };
    }
    if (j.status === 'AUTHORIZED') {
      return { outcome: 'AWAITING_APPROVAL', action: actionOf(j, viaStatus), reply: `The refund for ${entry.target} is approved. Say "check my refund" and I will run it.` };
    }
    this.refunds.delete(id);
    return this.describe(j, reply.status, viaStatus);
  }

  /** Sends nothing, creates no pending entry and no key. It does not claim that no request exists: the agent simply cannot see one. */
  private askNewOrExisting(intent: Extract<Intent, { kind: 'REFUND_REQUEST' }>): TurnResult {
    const what = `${formatGbp(intent.amountMinor)} for ${intent.target}`;
    return {
      outcome: 'NEEDS_INTENT',
      reply:
        `Is this a genuinely new refund, or are you trying to continue one you asked for earlier? I only remember refund requests from my current memory, ` +
        `so I cannot tell, and a request for ${what} may already exist at the governance gateway even though I cannot see it. ` +
        `I have not sent anything and have not created a request. ` +
        `If it is a new refund, say "New refund ${what}". ` +
        `If you meant to continue an earlier one, I cannot resume it once I have lost track of it: the Requests page is view-only (it shows what was recorded, ` +
        `and cannot run or resume a refund), and an approved refund that I can no longer see is not run by me and its approval lapses on its own.`,
    };
  }

  private async checkRefund(intent: Extract<Intent, { kind: 'REFUND_CHECK' }>, input: TurnInput): Promise<TurnResult> {
    const all = this.mine(input);
    if (all.length === 0) return this.cannotRecover();
    let list = all;
    if (intent.target) list = list.filter((r) => r.target === intent.target);
    if (intent.index !== undefined) list = list.filter((r) => all.indexOf(r) + 1 === intent.index);
    if (list.length === 0) return { outcome: 'NEEDS_SELECTION', reply: this.choices(all, 'I could not match that to one of your refund requests.') };
    if (list.length > 1) return { outcome: 'NEEDS_SELECTION', reply: this.choices(list, 'You have more than one refund request in progress.', all) };
    return this.progress(list[0]!, input.requesterRef);
  }

  /** Lists candidates numbered by their position among ALL of this requester's pending refunds, so "refund 2" always means the same one. */
  /**
   * "Retry", "again", "resubmit" and the like refer to an operation that already exists. The agent can only resolve one it still
   * remembers, and then only with that operation's ORIGINAL key and body. It never creates a refund from retry-like language.
   */
  private async retryRefund(intent: Extract<Intent, { kind: 'REFUND_RETRY' }>, input: TurnInput): Promise<TurnResult> {
    const all = this.mine(input);
    const list = all.filter((r) => (!intent.amountMinor || r.amountMinor === intent.amountMinor) && (!intent.target || r.target === intent.target));
    if (list.length === 0) return this.cannotRecover(intent);
    if (list.length > 1) return { outcome: 'NEEDS_SELECTION', reply: this.choices(list, 'More than one of your refund requests matches.', all) };
    return this.progress(list[0]!, input.requesterRef);
  }

  /**
   * The agent holds no record to resolve. That is normal after a refund finished, and also what happens if the agent was restarted,
   * because it deliberately has no database and keeps nothing across restarts. It cannot tell the two apart, so it says so, sends
   * nothing, creates nothing and generates no key. The Requests page shows what was recorded but is view-only: it cannot resume a refund.
   */
  private cannotRecover(intent?: { amountMinor?: string; target?: string }): TurnResult {
    const fresh = intent?.amountMinor && intent.target ? ` To make a NEW refund, say "New refund ${formatGbp(intent.amountMinor)} for ${intent.target}".` : ' To make a new refund, say, for example, "New refund £12.50 for TCK-1042".';
    return {
      outcome: 'NOT_RECOVERABLE',
      reply: `I have no record of that refund request in my memory. That is normal if it already finished here. If I was restarted I cannot recover earlier requests myself, so I have not sent, changed or repeated anything and I will not guess. The Requests page is view-only: it shows what was recorded, but it cannot run or resume a refund, and an approved refund that I can no longer see is not run by me (its approval lapses on its own).${fresh}`,
    };
  }

  private choices(list: PendingRefund[], lead: string, all: PendingRefund[] = list): string {
    const label = (r: PendingRefund) => `${all.indexOf(r) + 1}. ${formatGbp(r.amountMinor)} for ${r.target}`;
    return `${lead} Which one do you mean? ${list.map(label).join('; ')}. Say, for example, "check refund 1". I have not changed anything.`;
  }

  /** One bounded status check, then at most one execution. Nothing is guessed and nothing is repeated blindly. */
  private async progress(entry: PendingRefund, ref: string, lead = ''): Promise<TurnResult> {
    const gw = this.opts.gateway;
    const id = this.refundId(entry);
    const say = (r: TurnResult): TurnResult => (lead ? { ...r, reply: `${lead} ${r.reply}` } : r);

    let status: GatewayReply | null = null;
    try {
      status = await gw.statusByKey(entry.key, ref);
    } catch (err) {
      if (!(err instanceof GatewayTransportError)) throw err;
    }
    if (!status) return say(unconfirmed('I could not reach the governance gateway, so I do not know the state of that refund. Try again in a moment.'));
    if (status.status === 404) {
      // Never recorded (or the first submission was lost): resubmit the original body, same key and parameters.
      const out = await this.submitWithReconcile(entry.body, entry.key, ref);
      if (out.kind === 'unconfirmed') return say(unconfirmed());
      return say(this.afterSubmit(entry, out.reply, out.viaStatus));
    }
    if (status.status !== 200 || !status.json) {
      this.refunds.delete(id);
      return say(this.describe(status.json, status.status, false));
    }
    const j = status.json;
    entry.requestId = String(j.request_id);
    switch (j.status) {
      case 'AWAITING_APPROVAL':
        return say({ outcome: 'AWAITING_APPROVAL', action: actionOf(j, false), reply: `The refund for ${entry.target} is still waiting for the Business Owner to decide.` });
      case 'AUTHORIZED':
        return say(await this.executeRefund(entry, ref));
      case 'EXECUTED':
        return say(await this.fetchReceipt(entry, ref)); // completed earlier: only a matching retry returns the receipt
      default:
        this.refunds.delete(id);
        return say(this.describe(j, 200, false));
    }
  }

  private async executeRefund(entry: PendingRefund, ref: string): Promise<TurnResult> {
    const id = this.refundId(entry);
    let reply: GatewayReply | null = null;
    try {
      reply = await this.opts.gateway.execute(entry.requestId!, ref);
    } catch (err) {
      if (!(err instanceof GatewayTransportError)) throw err;
    }
    if (!reply) return this.afterLostExecute(entry, ref); // timeout: status first, never a blind second execute
    if (reply.status === 200 && reply.json?.status === 'EXECUTED') {
      this.refunds.delete(id);
      return this.completed(entry, reply.json);
    }
    if (reply.status === 409 && reply.json?.error === 'ACTION_IN_PROGRESS') {
      return { outcome: 'AWAITING_APPROVAL', reply: 'That refund is being processed right now. Ask me to check again in a moment.' };
    }
    if (reply.status === 504 || reply.status >= 500) return this.afterLostExecute(entry, ref);
    this.refunds.delete(id);
    return this.describe(reply.json, reply.status, false);
  }

  /** The execute response was lost or came back uncertain: ask for the status by key before anything else (R31.17). */
  private async afterLostExecute(entry: PendingRefund, ref: string): Promise<TurnResult> {
    let status: GatewayReply | null = null;
    try {
      status = await this.opts.gateway.statusByKey(entry.key, ref);
    } catch (err) {
      if (!(err instanceof GatewayTransportError)) throw err;
    }
    if (status?.status === 200 && status.json?.status === 'EXECUTED') return this.fetchReceipt(entry, ref);
    if (status?.status === 200 && status.json?.status === 'AUTHORIZED') {
      return { outcome: 'UNCONFIRMED', reply: 'The refund did not complete this time and nothing was applied. Say "check my refund" to try again.' };
    }
    if (status?.status === 200 && status.json) {
      this.refunds.delete(this.refundId(entry));
      return this.describe(status.json, 200, false);
    }
    return unconfirmed('I could not confirm whether that refund ran. It will not be repeated until I can see its state. Say "check my refund" in a moment.');
  }

  /** A completed write's receipt comes only from a matching retry (same key, same parameters), never from a status lookup. */
  private async fetchReceipt(entry: PendingRefund, ref: string): Promise<TurnResult> {
    const out = await this.submitWithReconcile(entry.body, entry.key, ref);
    if (out.kind === 'unconfirmed') return unconfirmed('The refund completed, but I could not fetch its receipt just now. Say "check my refund" to try again.');
    this.refunds.delete(this.refundId(entry));
    if (out.reply.status === 200 && out.reply.json?.status === 'EXECUTED') return this.completed(entry, out.reply.json);
    return this.describe(out.reply.json, out.reply.status, out.viaStatus);
  }

  private completed(entry: PendingRefund, j: any): TurnResult {
    const receipt = j.receipt && typeof j.receipt === 'object' ? (j.receipt as Record<string, unknown>) : undefined;
    return {
      outcome: 'COMPLETED', action: actionOf(j, Boolean(j.replay)), ...(receipt ? { receipt } : {}),
      reply: receipt
        ? `The refund request for ${formatGbp(entry.amountMinor)} on ${entry.target} was approved and recorded once. Here is the receipt.`
        : `The refund request for ${entry.target} was recorded once. A receipt is not available to me right now.`,
    };
  }

  // ---------------------------------------------------------------------------------------------------------------------
  private describe(json: any, httpStatus: number, resolvedByStatus: boolean): TurnResult {
    if (httpStatus !== 200 || !json || typeof json.status !== 'string') {
      const code = typeof json?.error === 'string' ? json.error : `HTTP_${httpStatus}`;
      return { outcome: 'ERROR', reply: `The governance gateway rejected the request (${code}). Nothing was executed.` };
    }
    const action = actionOf(json, resolvedByStatus);
    const explanation = typeof json.explanation === 'string' ? json.explanation : '';
    if (json.status === 'EXECUTED') {
      const records = Array.isArray(json.records) ? (json.records as Record<string, unknown>[]) : undefined;
      if (!records) {
        return { outcome: 'COMPLETED', action, reply: 'That read was already completed, and the result is not delivered a second time. Ask again to run a new governed read.' };
      }
      return {
        outcome: 'COMPLETED', action, records,
        reply: records.length === 0 ? 'The read was allowed and returned no records.' : `Allowed. Here ${records.length === 1 ? 'is the record' : `are ${records.length} records`}.`,
      };
    }
    const outcome: TurnOutcome = json.status === 'DENIED' ? 'DENIED' : json.status === 'INCOMPLETE' ? 'INCOMPLETE' : json.status === 'EXPIRED' ? 'DENIED' : 'ERROR';
    return { outcome, action, reply: explanation || 'The request was not completed.' };
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, v] of this.pending) if (v.expires <= t) this.pending.delete(k);
    for (const [k, v] of this.refunds) if (v.expires <= t) this.refunds.delete(k);
  }
}

const newKey = () => uuidv7().replaceAll('-', '');
const isInProgress = (r: GatewayReply) => r.status === 409 && r.json?.error === 'ACTION_IN_PROGRESS';
const unconfirmed = (reply = 'I could not confirm whether that request was recorded. Please try again in a moment; it will not be duplicated.'): TurnResult => ({ outcome: 'UNCONFIRMED', reply });
const actionOf = (j: any, replay: boolean): NonNullable<TurnResult['action']> => ({
  requestId: String(j.request_id), decision: (j.decision as string | null) ?? null, status: j.status as string, primaryReasonCode: (j.primary_reason_code as string | null) ?? null, replay: Boolean(j.replay) || replay,
});
