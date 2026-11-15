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
  /**
   * S4: a drafted reply exists for this request. Only its identity is returned here, never its text: the browser fetches the preview through the
   * Requester's own release route, which rechecks authorization and labels it as an AI-generated draft.
   */
  draft?: { requestId: string; hostedState: string };
}

export interface RuntimeOptions {
  gateway: Pick<GatewayClient, 'submit' | 'statusByKey' | 'execute'> & Partial<Pick<GatewayClient, 'release'>>;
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

/** One drafting request the agent asked for and has not seen finish. The body is kept so a retry is byte-for-byte the same (never a second model call). */
interface PendingDraft {
  handle: string;
  generation: string;
  key: string;
  body: Record<string, unknown>;
  ticket: string;
  requestId?: string;
  expires: number;
}
/** The text of the last draft THIS requester released. It is what a later "publish" submits explicitly: the agent never reads stored output any other way. */
interface ReleasedDraft {
  requestId: string;
  ticket: string;
  text: string;
}
interface PendingPublish {
  handle: string;
  generation: string;
  key: string;
  body: Record<string, unknown>;
  requestId?: string;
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
  private readonly drafts = new Map<string, PendingDraft>();
  private readonly released = new Map<string, ReleasedDraft>();
  private readonly publishes = new Map<string, PendingPublish>();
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
      case 'DRAFT_REPLY':
        return this.draftReply(intent, input);
      case 'DRAFT_CHECK':
        return this.draftCheck(input);
      case 'PUBLISH_DRAFT':
        return this.publishDraft(input);
      case 'PUBLISH_CHECK':
        return this.publishCheck(input);
      case 'UNKNOWN':
        return { outcome: 'NO_ACTION', reply: 'I can look up a support ticket (for example "Answer ticket TCK-1042"), draft a reply ("Draft a reply for TCK-1042"), publish a draft to the demonstration outbox ("Publish the draft"), ask for a refund ("Refund £12.50 for TCK-1042"), check a refund ("Check my refund"), or try an HR record lookup to see a denial.' };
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

  // ---------------------------------------------------------------------------------------------------------------------
  // drafting and publishing (S4)
  // ---------------------------------------------------------------------------------------------------------------------
  private scope = (input: TurnInput) => `${input.generation}|${input.handle}`;
  private myDraft(input: TurnInput): PendingDraft | undefined {
    return [...this.drafts.values()].find((d) => d.generation === input.generation && d.handle === input.handle);
  }
  /**
   * "Draft a reply for TCK-1042": a same-call governed READ of the ticket, then ONE hosted draft whose typed payload carries only the ticket id,
   * subject, summary and the user's bounded instructions. The agent never sends the customer's email, a conversation or anything else (D2).
   */
  private async draftReply(intent: Extract<Intent, { kind: 'DRAFT_REPLY' }>, input: TurnInput): Promise<TurnResult> {
    const c = this.opts.catalog;
    const tool = c.tools.draft_response_tool;
    if (!tool) throw new Error('catalog is missing the drafting tool');
    const existing = this.myDraft(input);
    if (existing && (!intent.recordId || existing.ticket === intent.recordId)) return this.progressDraft(existing, input.requesterRef, 'You already have a draft in progress.');
    if (!intent.recordId) return { outcome: 'NO_ACTION', reply: 'Which ticket should I draft a reply for? For example, "Draft a reply for TCK-1042". I have not sent anything.' };
    // 1. The governed read (a fresh key each time: it has no side effect and its records are only ever returned in the original call).
    const readKey = newKey();
    const read = await this.submitWithReconcile(
      this.buildBody({ kind: 'TICKET_READ', recordId: intent.recordId }, { key: readKey, correlationId: randomUUID(), timestamp: new Date(this.now()).toISOString(), expires: 0 }, input.generation),
      readKey, input.requesterRef,
    );
    if (read.kind === 'unconfirmed') return unconfirmed('I could not read the ticket just now, so I have not asked for a draft. Please try again in a moment.');
    const record = Array.isArray(read.reply.json?.records) ? (read.reply.json!.records as Record<string, unknown>[])[0] : undefined;
    if (read.reply.status !== 200 || !record) return this.describe(read.reply.json, read.reply.status, read.viaStatus);
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const ticket = { id: str(record.ticket_id) || intent.recordId, subject: str(record.subject), summary: str(record.summary) };
    if (!ticket.subject || !ticket.summary) return { outcome: 'NO_ACTION', reply: `I could not find a subject and summary for ${intent.recordId}, so I have not asked for a draft.` };
    // 2. ONE hosted draft with its own key. A repeat resolves THIS request; it never makes a second model call.
    const entry: PendingDraft = {
      handle: input.handle, generation: input.generation, key: newKey(), ticket: ticket.id, expires: this.now() + this.ttl,
      body: {
        agent_version: c.agentVersion, action_type: 'TOOL_INVOCATION', resource_type: 'TOOL', resource_id: tool.id, resource_version: tool.version,
        operation: tool.operation, requested_fields: [], declared_purpose: c.approvedPurpose, environment: c.environment,
        params: { ticket_id: ticket.id, ticket_subject: ticket.subject, ticket_summary: ticket.summary, ...(intent.instructions ? { instructions: intent.instructions } : {}) },
        idempotency_key: '', environment_generation: input.generation, correlation_id: randomUUID(), request_timestamp: new Date(this.now()).toISOString(),
      },
    };
    entry.body.idempotency_key = entry.key;
    this.drafts.set(this.scope(input), entry);
    const out = await this.submitWithReconcile(entry.body, entry.key, input.requesterRef);
    if (out.kind === 'unconfirmed') return unconfirmed('I could not confirm whether the draft was requested. It is not repeated: say "check my draft" in a moment.');
    return this.afterDraftReply(entry, input, out.reply, out.viaStatus);
  }
  /** Handles a Gateway reply about the draft: the original call (which carries the output), or a status. The model is never called from here. */
  private async afterDraftReply(entry: PendingDraft, input: TurnInput, reply: GatewayReply, viaStatus: boolean): Promise<TurnResult> {
    const j = reply.json;
    if (reply.status !== 200 || !j || typeof j.status !== 'string') {
      this.drafts.delete(this.scope(input));
      return this.describe(j, reply.status, viaStatus);
    }
    entry.requestId = String(j.request_id);
    const action = actionOf(j, viaStatus);
    const output = j.output as { text?: unknown } | undefined;
    if (j.status === 'EXECUTED' && output && typeof output.text === 'string') {
      this.drafts.delete(this.scope(input));
      this.released.set(this.scope(input), { requestId: entry.requestId, ticket: entry.ticket, text: output.text });
      return { outcome: 'COMPLETED', action, draft: { requestId: entry.requestId, hostedState: 'released' }, reply: `I drafted a reply for ${entry.ticket}. It is an AI-generated draft and needs human review before it is sent. The preview is below.` };
    }
    if (j.status === 'EXECUTED' || j.status === 'RESULT_RECORDED') return this.releaseDraft(entry, input, input.requesterRef);
    if (j.status === 'DISPATCHED') {
      return { outcome: 'UNCONFIRMED', action, reply: j.hosted_state === 'outcome_unknown' ? 'The draft was requested but its outcome is not known, and it will never be sent to the model again. Ask for a new draft if you want one.' : 'The draft is being produced and its outcome is not known yet. It will not be requested again. Say "check my draft" in a moment.' };
    }
    this.drafts.delete(this.scope(input));
    if (j.status === 'OUTCOME_UNKNOWN') return { outcome: 'UNCONFIRMED', action, reply: 'The outcome of the draft request is not known, and it will never be sent to the model again. Ask for a new draft if you want one.' };
    if (j.status === 'FAILED') return { outcome: 'ERROR', action, reply: 'The model provider reported that it could not process the draft. Nothing was drafted. Ask for a new draft to try again.' };
    if (j.status === 'OUTPUT_WITHHELD') return { outcome: 'DENIED', action, reply: `The draft exists but its output is withheld: ${typeof j.explanation === 'string' ? j.explanation : 'authorization was not confirmed at release.'}` };
    return this.describe(j, 200, viaStatus);
  }
  private async draftCheck(input: TurnInput): Promise<TurnResult> {
    const entry = this.myDraft(input);
    if (!entry) return { outcome: 'NOT_RECOVERABLE', reply: 'I have no draft in progress in my memory. I have not sent or repeated anything. To make one, say "Draft a reply for TCK-1042".' };
    return this.progressDraft(entry, input.requesterRef);
  }
  private async progressDraft(entry: PendingDraft, ref: string, lead = ''): Promise<TurnResult> {
    const input = { generation: entry.generation, handle: entry.handle, requesterRef: ref, message: '' } as TurnInput;
    let status: GatewayReply | null = null;
    try {
      status = await this.opts.gateway.statusByKey(entry.key, ref);
    } catch (err) {
      if (!(err instanceof GatewayTransportError)) throw err;
    }
    const say = (r: TurnResult): TurnResult => (lead ? { ...r, reply: `${lead} ${r.reply}` } : r);
    if (!status) return say(unconfirmed('I could not reach the governance gateway, so I do not know the state of that draft. Try again in a moment.'));
    if (status.status === 404) {
      const out = await this.submitWithReconcile(entry.body, entry.key, ref); // never recorded: the SAME key and body, so it can only ever make one request
      if (out.kind === 'unconfirmed') return say(unconfirmed());
      return say(await this.afterDraftReply(entry, input, out.reply, out.viaStatus));
    }
    return say(await this.afterDraftReply(entry, input, status, true));
  }
  /** An Output Release Request: the stored draft, rechecked by the server. The agent never reruns the model to get it. */
  private async releaseDraft(entry: PendingDraft, input: TurnInput, ref: string): Promise<TurnResult> {
    const release = this.opts.gateway.release;
    if (!release) return { outcome: 'ERROR', reply: 'I cannot request the stored draft right now. Nothing was repeated.' };
    let reply: GatewayReply | null = null;
    try {
      reply = await release.call(this.opts.gateway, entry.requestId!, ref);
    } catch (err) {
      if (!(err instanceof GatewayTransportError)) throw err;
    }
    if (!reply) return unconfirmed('I could not fetch the stored draft just now. Say "check my draft" to try again; the model will not be called again.');
    const j = reply.json;
    const output = j?.output as { text?: unknown } | undefined;
    if (reply.status === 200 && j?.release === 'RELEASED' && output && typeof output.text === 'string') {
      this.drafts.delete(this.scope(input));
      this.released.set(this.scope(input), { requestId: entry.requestId!, ticket: entry.ticket, text: output.text });
      return { outcome: 'COMPLETED', action: actionOf(j, true), draft: { requestId: entry.requestId!, hostedState: 'released' }, reply: `Here is the stored draft for ${entry.ticket}. It is an AI-generated draft and needs human review before it is sent.` };
    }
    if (reply.status === 200 && j?.release === 'WITHHELD') {
      if (j.status === 'OUTPUT_WITHHELD') this.drafts.delete(this.scope(input));
      return { outcome: 'DENIED', action: actionOf(j, true), reply: `The draft is not being released: ${typeof j.explanation === 'string' ? j.explanation : 'authorization was not confirmed.'}` };
    }
    if (reply.status === 401) return { outcome: 'ERROR', reply: 'I am not authorized to fetch that draft any more. Nothing was repeated.' };
    return unconfirmed('I could not fetch the stored draft just now. Say "check my draft" to try again; the model will not be called again.');
  }
  /** "Publish the draft": the text released earlier is submitted EXPLICITLY as the request's parameters. The approval binds to exactly this text and the outbox. */
  private async publishDraft(input: TurnInput): Promise<TurnResult> {
    const c = this.opts.catalog;
    const tool = c.tools.publish_message_tool;
    if (!tool) throw new Error('catalog is missing the publication tool');
    const draft = this.released.get(this.scope(input));
    if (!draft) return { outcome: 'NO_ACTION', reply: 'I have no released draft in my memory to publish. Ask me to draft a reply first. I have not sent anything.' };
    const existing = [...this.publishes.values()].find((p) => p.generation === input.generation && p.handle === input.handle);
    if (existing) return this.progressPublish(existing, input.requesterRef, 'You already have a publication in progress.');
    const entry: PendingPublish = {
      handle: input.handle, generation: input.generation, key: newKey(), expires: this.now() + this.ttl,
      body: {
        agent_version: c.agentVersion, action_type: 'TOOL_INVOCATION', resource_type: 'TOOL', resource_id: tool.id, resource_version: tool.version,
        operation: tool.operation, requested_fields: [], declared_purpose: c.approvedPurpose, environment: c.environment,
        params: { message: draft.text, destination: 'DEMO_OUTBOX' },
        idempotency_key: '', environment_generation: input.generation, correlation_id: randomUUID(), request_timestamp: new Date(this.now()).toISOString(),
      },
    };
    entry.body.idempotency_key = entry.key;
    this.publishes.set(this.scope(input), entry);
    const out = await this.submitWithReconcile(entry.body, entry.key, input.requesterRef);
    if (out.kind === 'unconfirmed') return unconfirmed('I could not confirm whether the publication was requested. Say "check my publication" in a moment; it will not be duplicated.');
    return this.afterPublish(entry, input, out.reply, out.viaStatus);
  }
  private async publishCheck(input: TurnInput): Promise<TurnResult> {
    const entry = [...this.publishes.values()].find((p) => p.generation === input.generation && p.handle === input.handle);
    if (!entry) return { outcome: 'NOT_RECOVERABLE', reply: 'I have no publication in progress in my memory. I have not sent or repeated anything.' };
    return this.progressPublish(entry, input.requesterRef);
  }
  private async progressPublish(entry: PendingPublish, ref: string, lead = ''): Promise<TurnResult> {
    const input = { generation: entry.generation, handle: entry.handle, requesterRef: ref, message: '' } as TurnInput;
    let status: GatewayReply | null = null;
    try {
      status = await this.opts.gateway.statusByKey(entry.key, ref);
    } catch (err) {
      if (!(err instanceof GatewayTransportError)) throw err;
    }
    const say = (r: TurnResult): TurnResult => (lead ? { ...r, reply: `${lead} ${r.reply}` } : r);
    if (!status) return say(unconfirmed('I could not reach the governance gateway, so I do not know the state of that publication. Try again in a moment.'));
    if (status.status === 404) {
      const out = await this.submitWithReconcile(entry.body, entry.key, ref);
      if (out.kind === 'unconfirmed') return say(unconfirmed());
      return say(await this.afterPublish(entry, input, out.reply, out.viaStatus));
    }
    return say(await this.afterPublish(entry, input, status, true));
  }
  private async afterPublish(entry: PendingPublish, input: TurnInput, reply: GatewayReply, viaStatus: boolean): Promise<TurnResult> {
    const j = reply.json;
    const id = this.scope(input);
    if (reply.status !== 200 || !j || typeof j.status !== 'string') {
      this.publishes.delete(id);
      return this.describe(j, reply.status, viaStatus);
    }
    entry.requestId = String(j.request_id);
    if (j.status === 'AWAITING_APPROVAL') return { outcome: 'AWAITING_APPROVAL', action: actionOf(j, viaStatus), reply: 'Publishing this draft to the demonstration outbox needs approval from the Business Owner for exactly this text. I have not published anything. Say "check my publication" once it has been decided.' };
    if (j.status === 'AUTHORIZED') {
      let ex: GatewayReply | null = null;
      try {
        ex = await this.opts.gateway.execute(entry.requestId, input.requesterRef);
      } catch (err) {
        if (!(err instanceof GatewayTransportError)) throw err;
      }
      if (!ex) return unconfirmed('I could not confirm whether the publication ran. It will not be repeated until I can see its state. Say "check my publication" in a moment.');
      if (ex.status === 200 && ex.json?.status === 'EXECUTED') {
        this.publishes.delete(id);
        const receipt = ex.json.receipt && typeof ex.json.receipt === 'object' ? (ex.json.receipt as Record<string, unknown>) : undefined;
        return { outcome: 'COMPLETED', action: actionOf(ex.json, false), ...(receipt ? { receipt } : {}), reply: 'The approved text was written to the demonstration outbox. It is a synthetic message: nothing was sent or delivered to anyone.' };
      }
      if (ex.status === 409 && ex.json?.error === 'ACTION_IN_PROGRESS') return { outcome: 'AWAITING_APPROVAL', reply: 'That publication is being processed right now. Ask me to check again in a moment.' };
      this.publishes.delete(id);
      return this.describe(ex.json, ex.status, false);
    }
    if (j.status === 'EXECUTED') {
      this.publishes.delete(id);
      return { outcome: 'COMPLETED', action: actionOf(j, viaStatus), reply: 'That publication was already written to the demonstration outbox once. Nothing was sent.' };
    }
    this.publishes.delete(id);
    return this.describe(j, 200, viaStatus);
  }
  private sweep(): void {
    const t = this.now();
    for (const [k, v] of this.drafts) if (v.expires <= t) this.drafts.delete(k);
    for (const [k, v] of this.publishes) if (v.expires <= t) this.publishes.delete(k);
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
