# PurposeGovGate Implementation Notes

> **Status: PROPOSED DESIGN. Not requirements. Not approved architecture.**
>
> This file holds implementation material moved out of the original requirements draft (`docs/requirements-original.md`), plus project delivery checklists. None of it is approved design. The authoritative requirements are in `.kiro/specs/purposegovgate-mvp/requirements.md`. Where this file conflicts with those requirements, the requirements win.
>
> Items marked **Revision needed (unresolved)** are known gaps or conflicts between the original proposal and the requirements. They are open design questions. They must not be read as approved architecture, and `design.md` must resolve each one explicitly.
>
> Sections 11 (traceability) and 12 (change log and superseded criteria) are reference records, not design. Section 13 lists proposed design preferences for `design.md`, together with the binding guarantees any design must keep. Section 14 holds state transition tables derived from the requirements, for checking and test planning; the requirements remain authoritative.

## 1. Proposed data model

The tables below are copied from the original draft. Notes after each table list changes the requirements imply.

### 1.1 Agents

| Field | Type | Required | Notes |
|---|---|---|---|
| `agent_id` | UUID | Yes | Primary key |
| `name` | string | Yes | Unique within environment |
| `version` | string | Yes | Semantic version or comparable identifier |
| `description` | string | Yes | Human-readable description |
| `environment` | enum | Yes | `DEV`, `STAGING`, `PRODUCTION` |
| `approved_purpose` | string | Yes | Registered purpose |
| `use_case_id` | UUID | Yes | Linked use case (exactly one, Requirement 5.9) |
| `status` | enum | Yes | `DRAFT`, `ACTIVE`, `SUSPENDED`, `RETIRED` |
| `created_at` | timestamp | Yes | UTC |
| `updated_at` | timestamp | Yes | UTC |

**Revision needed (unresolved):**

- Add `owner` (Requirement 1.1) and an agent-version-history table (Requirement 1.5).
- Add a reference to the Supported Integration credential that authenticates the agent (Requirement 9.1).
- `SUSPENDED` may only be set by a human (Requirement 27). Record the reason and the acting user.
- Lifecycle reason codes: no matching agent record gives `AGENT_NOT_REGISTERED`; a record with status `DRAFT`, `SUSPENDED`, or `RETIRED` gives `AGENT_NOT_ACTIVE` (Requirements 1.4, 10.5 and 27.5). Agent-facing responses must not include lifecycle details (Requirement 11.12).
- The `PRODUCTION` environment value can be recorded but must not lead to production execution (Requirement 24.5).

### 1.2 Use cases

| Field | Type | Required | Notes |
|---|---|---|---|
| `use_case_id` | UUID | Yes | Primary key |
| `name` | string | Yes | Unique |
| `description` | string | Yes | Human-readable description |
| `intended_purpose` | string | Yes | Specific approved purpose |
| `risk_tier` | enum | Yes | `LOW`, `MEDIUM`, `HIGH`, `CRITICAL` |
| `business_owner` | string | Yes | Named accountable owner |
| `data_owner` | string | Yes | Named data owner |
| `security_owner` | string | Yes | Named security owner |
| `legal_owner` | string | Yes | Named legal or privacy owner |
| `status` | enum | Yes | `DRAFT`, `ACTIVE`, `SUSPENDED`, `RETIRED` |
| `version` | integer | Yes | Incremented on material change |

**Revision needed (unresolved):**

- Owner fields should reference human user accounts, not free-text strings (Requirement 6.3). The same account may appear in more than one owner field (Requirement 6.6).
- Add `deployment_environment` (Requirement 5.1).
- Add link tables for Datasets, Tools, Models, and Integrations (Requirements 2.9 and 5.3).
- Add a risk-tier change record with a reason and reviewer approval (Requirements 7.6 and 7.7).

### 1.3 Datasets

| Field | Type | Required | Notes |
|---|---|---|---|
| `dataset_id` | UUID | Yes | Primary key |
| `name` | string | Yes | Unique |
| `version` | string | Yes | Dataset version |
| `owner` | string | Yes | Named data owner |
| `classification` | enum | Yes | Dataset-level classification |
| `description` | string | Yes | Human-readable description |
| `approved_purposes` | array | Yes | Allowed purpose identifiers |
| `status` | enum | Yes | `ACTIVE`, `RETIRED` |
| `fields` | array | Yes | Field definitions and classifications |

**Revision needed (unresolved):** add `source_system` (Requirement 3.1). The original prose required it but the original table omitted it.

### 1.4 Tools

| Field | Type | Required | Notes |
|---|---|---|---|
| `tool_id` | UUID | Yes | Primary key |
| `name` | string | Yes | Unique |
| `provider` | string | Yes | Internal or external provider |
| `operation` | enum | Yes | `READ`, `WRITE`, `EXTERNAL_COMMUNICATION`, `FINANCIAL`, `DEPLOYMENT`, `DESTRUCTIVE` |
| `risk_level` | enum | Yes | `LOW`, `MEDIUM`, `HIGH`, `CRITICAL` |
| `owner` | string | Yes | Named tool owner |
| `description` | string | Yes | Human-readable description |
| `version` | string | Yes | Tool version |
| `status` | enum | Yes | `ACTIVE`, `RETIRED` |

**Revision needed (unresolved):** `provider` should reference a registered Vendor (Requirements 2.9 and 4.1).

### 1.5 Models, vendors, integrations (new proposal)

The original draft named these assets but defined no tables for them.

| Table | Fields |
|---|---|
| `models` | `model_id`, `name`, `version`, `vendor_id`, `owner`, `description`, `status` (`ACTIVE`, `RETIRED`) |
| `vendors` | `vendor_id`, `name`, `description`, `owner`, `status` |
| `integrations` | `integration_id`, `name`, `vendor_id`, `version`, `owner`, `description`, `status` |
| `use_case_assets` | `use_case_id`, `asset_type`, `asset_id` (link table for Requirement 2.9; Vendors relate through the assets they provide) |

The "unlinked" flag in Requirement 2.10 can be computed from `use_case_assets`.

### 1.6 Permissions

| Field | Type | Required | Notes |
|---|---|---|---|
| `permission_id` | UUID | Yes | Primary key |
| `agent_id` | UUID | Yes | Linked agent |
| `resource_type` | enum | Yes | `DATASET` or `TOOL` |
| `resource_id` | UUID | Yes | Dataset or tool identifier |
| `purpose` | string | Yes | Must match approved purpose |
| `operation` | enum | Yes | Allowed operation |
| `environment` | enum | Yes | Allowed environment |
| `allowed_fields` | array | No | Required for dataset permissions |
| `valid_from` | timestamp | Yes | Permission start |
| `valid_until` | timestamp | Yes | Permission expiry |
| `created_by` | string | Yes | Authorized administrator |
| `status` | enum | Yes | `ACTIVE`, `REVOKED`, `EXPIRED` |

**Revision needed (unresolved):** add `resource_version` or an approved-version list (Requirements 8.1 and 13.8).

### 1.7 Policy rules (new proposal)

Applicability behavior is now set by Requirement 30 and the glossary terms Rule Scope, Rule Applicability, and Applicable Policy Change. This section only proposes storage. The evaluation mechanism belongs in `design.md`.

| Field | Notes |
|---|---|
| `rule_id` | Stable identifier |
| `rule_revision` | Increments only when Enforcement Content changes (Requirement 30.7) |
| `scope_agent_id`, `scope_use_case_id`, `scope_purpose`, `scope_resource_id`, `scope_operation`, `scope_environment` | Each holds one exact identifier or `"*"`; nothing else is accepted (Requirements 30.1 and 30.2) |
| `effect`, `conditions`, `obligations`, `approval_requirement` | Enforcement Content |
| `documentation` | Free text; editing it does not increment `rule_revision` |
| `policy_version` | Overall policy version for this enforced revision |

Proposed mechanism, for `design.md` to confirm: on each rule add, change, or remove, compare the old and new scope with every APPROVED approval's and PENDING task's stored scope values (Requirement 30.11). Because only exact values and `"*"` are allowed, applicability is a per-field equality-or-wildcard test. This covers newly added rules whose IDs were never in the approval's Applicable Rule Set (Requirement 30.4).

Blocked-request recovery (Requirements 30.9 to 30.15): a reviewer can request re-evaluation or invalidate the approval, but nothing can manually release the request. A complete re-evaluation that finds no applicable change lifts the block only if the approval is still valid. The request then goes through full revalidation. Any applicable change, expiry, consumption, or invalidation ends the request and requires a fresh request and approval. An indeterminate result keeps the request blocked.

**Revision needed (unresolved; see section 13 for the proposed preference):**

- Whether the comparison runs inside the rule-save transaction or as a queued job. Either choice must preserve Requirement 13.14 (no stale execution).
- How "resource" scope relates to resource version. The current proposal matches the resource ID; version changes are caught by Requirement 13.8.

### 1.8 Suspensions (new proposal)

| Field | Notes |
|---|---|
| `suspension_id` | Primary key |
| `target_type` | `AGENT` or `ACTION_CATEGORY` |
| `agent_id` or (`use_case_id`, `operation`) | Target |
| `reason`, `suspended_by`, `suspended_at`, `resumed_by`, `resumed_at`, `resume_reason` | Human actor only (Requirement 27) |

`suspension_requests`: `request_id`, `target`, `reason`, `requested_by` (Business, Data, or Legal Owner of that use case), `status` (`OPEN`, `APPLIED`, `DECLINED`, `WITHDRAWN`), `decided_by`, `decided_at`. A request never changes enforcement by itself (Requirement 27.11).

Authorization: an Administrator may act on any use case; a Security Owner only on use cases where that user is the assigned Security Owner (Requirements 27.3 and 27.10).

On suspension, set every unconsumed `APPROVED` approval and `PENDING` task in scope to `INVALIDATED`, with `invalidation_reason = SUSPENSION`. The scope is all of the agent's requests for an agent suspension, or that use case and operation type for a category suspension (Requirements 27.13 and 27.14). Do this in the same transaction that records the suspension. Resuming does not touch permissions or approvals, and invalidated actions need a fresh request and approval (Requirements 27.12 and 27.15). Executions committed to start before the suspension, and their records, are left unchanged (Requirement 27.16).

### 1.9 Action requests

| Field | Type | Required | Notes |
|---|---|---|---|
| `request_id` | UUID | Yes | Primary key |
| `agent_id` | UUID | Yes | Requesting agent |
| `agent_version` | string | Yes | Requested agent version |
| `action_type` | enum | Yes | `DATA_ACCESS`, `TOOL_INVOCATION`, `MODEL_INFERENCE`, `HIGH_IMPACT_ACTION` |
| `resource_type` | enum | Yes | `DATASET`, `TOOL`, or `EXTERNAL_SERVICE` |
| `resource_id` | UUID | Yes | Requested resource |
| `operation` | enum | Yes | Requested operation |
| `requested_fields` | array | No | Requested dataset fields |
| `purpose` | string | Yes | Requested purpose |
| `request_context` | object | Yes | Trusted context supplied by the application |
| `request_digest` | string | Yes | Cryptographic digest of canonical request fields |
| `correlation_id` | UUID | Yes | Trace identifier |
| `created_at` | timestamp | Yes | UTC |
| `status` | enum | Yes | `PENDING`, `ALLOWED`, `DENIED`, `APPROVAL_REQUIRED`, `APPROVED`, `EXECUTED`, `FAILED`, `EXPIRED` (original; superseded, see below) |

**Revision needed (unresolved):**

- Replace the `status` values with the Action Request Status set from the requirements glossary: `INCOMPLETE`, `DENIED`, `AWAITING_APPROVAL`, `AUTHORIZED`, `BLOCKED_PENDING_REVIEW`, `DISPATCHED`, `RESULT_RECORDED`, `EXECUTED`, `FAILED`, `OUTCOME_UNKNOWN`, `OUTPUT_WITHHELD`, `EXPIRED`. Add `previous_status` for `BLOCKED_PENDING_REVIEW` (Requirement 30.12). There is no separately committed `EXECUTING` state (Requirement 31.6).
- `agent_id` must come from the authenticated integration credential, not the request body (Requirement 9.1).
- Add `requester_id`, resolved server-side from a validated Requester Session Reference (Requirements 9.11, 9.12 and 10.11). Store only an opaque, non-usable reference to the session (Requirement 17.6).
- Add `resource_version` and an `action_parameters` object (for example refund amount, currency, target ticket) so the digest covers all Material Parameters (Requirements 10.2, 10.7 and 13.3).
- Make Material Parameter columns write-once; only `status` changes (Requirement 10.8). Add `supersedes_request_id` for replacement requests (Requirement 12.18).
- `HIGH_IMPACT_ACTION` as an `action_type` lets callers classify their own requests, which overlaps with the classification derived from tool operation and risk level (Requirement 7.4). Consider removing it.
- At-most-once execution comes from the Execution Commit Point (Requirements 14.1 and 31.6), not from an `EXECUTING` status. Concurrency ownership (`ACTION_IN_PROGRESS`, Requirement 14.6) needs a concurrency control such as a per-request row lock; see section 13.
- Add a `BLOCKED_PENDING_REVIEW` status (Requirement 30.8).
- Store the Rule Scope values used at decision time (Requirement 30.11).
- Add `idempotency_key` and `environment_generation` (Requirements 10.2 and 34). `correlation_id` stays a non-unique trace field (Requirement 34.20).

**Idempotency mappings (new proposal, Requirement 34):**

| Field | Notes |
|---|---|
| `environment_generation` | Current generation, from server state |
| `integration_id` | From the authenticated integration credential |
| `requester_account_id` | Resolved from the validated Requester Session Reference; never the session reference itself |
| `idempotency_key` | Caller-generated; bounded length and character set |
| `request_id` | The original Action Request |
| `request_digest` | Digest of the original Material Parameters |
| `created_at` | Server time |

Proposal: a unique constraint on (`environment_generation`, `integration_id`, `requester_account_id`, `idempotency_key`). Insert the mapping inside the intake transaction, in the same commit as the request, its Decision, and any same-call local effect or Dispatch Reservation (Requirement 34.3). A unique-constraint violation means a concurrent or earlier submission: read the existing mapping and resolve under Requirements 34.5 to 34.12. An insert still blocked by an uncommitted concurrent transaction resolves to `ACTION_IN_PROGRESS` (Requirement 34.9). Requests with no established Requester get no mapping (Requirement 34.17).

### 1.10 Decisions

| Field | Type | Required | Notes |
|---|---|---|---|
| `decision_id` | UUID | Yes | Primary key |
| `request_id` | UUID | Yes | Linked action request |
| `decision` | enum | Yes | `ALLOW`, `DENY`, `REQUIRE_APPROVAL`, `UNKNOWN_OR_INCOMPLETE` |
| `reason_code` | string | Yes | Stable machine-readable reason |
| `explanation` | string | Yes | Human-readable explanation |
| `policy_version` | string | Yes | Policy version used |
| `matched_rules` | array | Yes | Rules that affected the decision |
| `evaluated_at` | timestamp | Yes | UTC |
| `decision_maker` | enum | Yes | `POLICY_ENGINE` or `HUMAN` |

**Revision needed (unresolved):** add `applicable_rule_set`, a list of (`rule_id`, `rule_revision`) pairs (Requirement 11.9).

### 1.11 Approvals

| Field | Type | Required | Notes |
|---|---|---|---|
| `approval_id` | UUID | Yes | Primary key |
| `request_id` | UUID | Yes | Linked action request |
| `request_digest` | string | Yes | Must match action request |
| `approver_id` | string | Yes | Named human approver |
| `approver_role` | enum | Yes | `BUSINESS_OWNER`, `DATA_OWNER`, `SECURITY_OWNER`, `LEGAL_OWNER` |
| `decision` | enum | Yes | `APPROVE` or `REJECT` |
| `comment` | string | No | Optional approver comment |
| `decided_at` | timestamp | Yes | UTC |
| `expires_at` | timestamp | Yes | Approval expiry |
| `status` | enum | Yes | `PENDING`, `APPROVED`, `REJECTED`, `EXPIRED`, `CONSUMED` (original; superseded, see below) |

**Revision needed (unresolved):**

- Split into `approval_tasks` (status `PENDING`, `APPROVED`, `REJECTED`, `EXPIRED`, `INVALIDATED`) and `approvals` (status `APPROVED`, `CONSUMED`, `EXPIRED`, `INVALIDATED`), matching the glossary. An `approvals` row exists only after an accepted APPROVE (Requirement 12.4).
- Eligibility is checked against the current role holder at decision time and again at the commit point (Requirements 12.4, 12.22 and 13.10).

- Add the `INVALIDATED` status (Requirement 12.16) and `invalidation_reason` (`APPLICABLE_POLICY_CHANGE`, `SUSPENSION`, `REVIEWER`). This selects between `APPROVAL_POLICY_CHANGED` and `APPROVAL_INVALIDATED` at revalidation (Requirements 13.6 and 13.13).
- Add `policy_version` and `applicable_rule_set` (Requirement 12.7).
- Add `consumed_at` or `consumed_by_execution_id` (Requirement 14.2).
- `approver_id`, `decision`, and `decided_at` cannot be required while the status is `PENDING`. Either make them nullable or split the table into `approval_tasks` and `approval_decisions`.
- Enforce `approver_id != action_requests.requester_id` on the server (Requirement 12.13), and also check it during revalidation (Requirement 13.2).
- A unique constraint on `request_id` and an atomic status transition from `APPROVED` to `CONSUMED` would satisfy Requirement 14.

### 1.12 Audit events

| Field | Type | Required | Notes |
|---|---|---|---|
| `event_id` | UUID | Yes | Primary key |
| `sequence_number` | integer | Yes | Monotonic ordering value |
| `timestamp` | timestamp | Yes | UTC |
| `actor_id` | string | Yes | Agent, user, or system identity |
| `actor_type` | enum | Yes | `AGENT`, `USER`, `SYSTEM` |
| `action` | string | Yes | Event action |
| `resource_type` | enum | Yes | Event resource type |
| `resource_id` | string | Yes | Event resource identifier |
| `decision` | enum | No | Decision, where applicable |
| `reason_code` | string | No | Stable reason code |
| `correlation_id` | UUID | Yes | Trace identifier |
| `policy_version` | string | No | Policy version, where applicable |
| `payload_summary` | object | Yes | Redacted structured event summary |

`actor_id` holds an internal account ID or agent ID only. Do not store email, IP address, device ID, or user-agent (Requirement 17.5).

**Proposed append-only controls (Requirement 16):** the application database role gets INSERT and SELECT only on the audit table, and a trigger rejects UPDATE and DELETE. Optionally, each event stores a hash of the previous event. These controls resist accidental or application-level changes only. They do not stop a privileged database or infrastructure operator. A hash chain only helps detect some inconsistencies, because an operator who can rewrite events can also recompute the chain. Documentation must not describe any of this as tamper-proof or immutable (Requirements 16.9 and 16.10).

**Proposed Execution Commit Point (Requirements 16.4 and 31.6):** in one transaction under the request's concurrency control:

1. check eligibility;
2. revalidate;
3. insert the Pre-Execution Audit Record;
4. mark the approval `CONSUMED`;
5. apply the fixture mutation or read;
6. set `EXECUTED` and write the Execution Evidence;
7. commit.

There is no separately committed `EXECUTING` stage. Rollback leaves neither effect nor success evidence. For hosted model operations, the Dispatch Reservation commits first and the provider call happens outside any write transaction (Requirement 32).

**Findings (Requirements 15.12 and 33):** store all matching Findings, each with a finding ID, check ID, and code, in the Decision or Re-evaluation Record event. External responses carry only the Primary Reason Code.

**Operational error logs are not the audit ledger (Requirement 15.11).** Keep them separate and label them so.

### 1.13 Monitoring configuration and retention metadata (new proposal)

| Table | Fields |
|---|---|
| `monitoring_checks` | `check_id`, `threshold`, `window`, `severity`, `enabled`, `is_demo_default`, `config_version`, `limitation_text` |
| `output_check_config` | `min_length` (20, inclusive), `max_length` (2000, inclusive), `min_drafts_before_rate` (20), `rate_threshold_percent` (25) |
| `prohibited_phrase_lists` | `list_version`, `phrases`, `created_by`, `created_at`, `label` = "heuristic" (Requirements 18.20 and 18.21) |
| `cost_config` | Per-call synthetic unit costs for model and tool calls. No vendor billing data (Requirement 18.19) |
| `alerts` | Adds `threshold_config` (value, window, `config_version`), `observed_value`, `first_seen`, `last_seen`, `occurrence_count` (Requirements 18.10 and 18.11) |
| `settings` | `audit_retention_period`, labeled "informational, not enforced" (Requirement 29.1) |

Demonstration defaults (Requirement 18; all configurable and labeled as demo defaults):

| Check | Fires when |
|---|---|
| MON-REPEATED-DENIAL | The third DENY for the same agent, resource, and operation within a rolling 10 minutes |
| MON-UNAPPROVED-TOOL | Any `TOOL_ACCESS_NOT_APPROVED` |
| MON-OUT-OF-SCOPE-DATA | Any `DATASET_ACCESS_NOT_APPROVED` (HIGH) or `PROHIBITED_FIELD_REQUESTED` (CRITICAL) |
| MON-DATA-VOLUME | More than 200 successfully returned records per agent in a rolling 60 minutes |
| MON-TOOL-USAGE | More than 30 started tool executions per agent in a rolling 60 minutes, excluding approval polling, evaluation-only requests, and read-only governance queries |
| MON-COST | More than 5.00 synthetic cost units per agent per UTC calendar day |
| MON-OUTPUT-CHECK | Draft length outside 20 to 2,000 characters inclusive, or a match against the active prohibited-phrase list. A draft that fails several rules counts once |
| MON-OUTPUT-DRIFT | Evaluated only once 20 drafts exist; more than 25% failing among the last 20 (6 of 20 fires, 5 of 20 does not) |

Grouping: an open alert with the same check ID, agent, resource, and operation absorbs new matches while the condition continues (Requirement 18.10).

The customer-facing draft preview label is the fixed text "AI-generated draft. Requires human review before sending." (Requirement 18.22). It is a display label, not an output check, so it is not added to the agent's draft text.

**Demonstration phrase list `demo-phrases-v1` (Requirements 18.24 to 18.26):**

| Entry |
|---|
| `your refund has been processed` |
| `your refund has been issued` |
| `we have already refunded` |

- Matching: case-insensitive literal substring on the draft text. No stemming, semantic classification, or model-based interpretation.
- Purpose: a heuristic review signal for premature refund-completion language. It does not detect hallucinations and does not prove a factual error.
- Counting: a draft that matches one phrase or all three counts as one failing draft (Requirement 18.8).
- Known false positives: quoted or negated uses, for example "we cannot confirm that your refund has been issued", or a draft quoting a customer who wrote "you said your refund has been processed".
- Known false negatives: different wording ("the refund went through"), extra whitespace or line breaks inside a phrase, typos, and other languages.
- A match never changes permissions, policy, suspension, or approvals (Requirement 18.14).

### 1.14 Demonstration outbox (new proposal)

`customer_messages_demo` holds `message_id`, `request_id`, `body`, `created_at`, and the fixed values `synthetic = true` and `delivered = false`. No delivery worker or outbound connector exists (Requirement 28).

## 2. Proposed API contracts

The examples come from the original draft.

### 2.1 Create action request

`POST /api/v1/governance/actions`

Original request example:

```json
{
  "agent_id": "uuid",
  "agent_version": "1.0.0",
  "action_type": "TOOL_INVOCATION",
  "resource_type": "TOOL",
  "resource_id": "uuid",
  "operation": "FINANCIAL",
  "requested_fields": [],
  "purpose": "customer_support_refund",
  "request_context": {
    "user_id": "demo-user-001",
    "session_id": "demo-session-001",
    "environment": "DEV",
    "trace_id": "uuid"
  },
  "correlation_id": "uuid"
}
```

**Revision needed (unresolved, Requirement 9):**

- `agent_id`, `request_context.user_id`, and `session_id` are client-supplied identity fields. Replace `user_id` and `session_id` with a `requester_session_reference` issued by the System. The server validates its issuer, expiry, requester, and binding to the authenticated integration (Requirement 9.11), and never accepts a bare user ID (Requirement 9.12). If `agent_id` stays in the body for convenience, the server must reject any mismatch with `CALLER_IDENTITY_MISMATCH` (Requirement 9.4). Raw tokens are never logged.
- Add `resource_version` and `action_parameters` (Requirement 10.2).
- Add `idempotency_key` (caller-generated, reused on every retry of the same intended operation) and `environment_generation` (checked against the current generation, never trusted for scoping) (Requirements 10.2, 34.1, 34.2 and 34.19).

Successful response (original):

```json
{
  "request_id": "uuid",
  "decision": "REQUIRE_APPROVAL",
  "reason_code": "HUMAN_APPROVAL_REQUIRED",
  "explanation": "Refund requests require approval from the business owner.",
  "policy_version": "1.0.0",
  "approval_request_id": "uuid",
  "audit_event_id": "uuid"
}
```

Denied response (original):

```json
{
  "request_id": "uuid",
  "decision": "DENY",
  "reason_code": "DATASET_ACCESS_NOT_APPROVED",
  "explanation": "SupportRefundAgent is not approved to access HR records.",
  "policy_version": "1.0.0",
  "approval_request_id": null,
  "audit_event_id": "uuid"
}
```

**Revision needed (unresolved):** add `matched_rules`, `applicable_rule_set`, `requested_resource`, and `required_approver_role` (Requirement 11.9).

### 2.2 Submit approval

`POST /api/v1/governance/approvals/{approval_id}/decision`

Original request example:

```json
{
  "decision": "APPROVE",
  "comment": "Approved for the requested customer refund.",
  "approver_id": "business-owner-001"
}
```

**Revision needed (unresolved, Requirements 9.2 and 12.13):** remove `approver_id` from the body, because the approver is the authenticated session user. Reject the decision with `REQUESTER_CANNOT_APPROVE` when that user is the Requester. Consider including the `request_digest` the approver was shown, so the server can confirm the approver saw the current parameters.

Response (original):

```json
{
  "approval_id": "uuid",
  "request_id": "uuid",
  "status": "APPROVED",
  "expires_at": "timestamp"
}
```

### 2.3 Execute an approved action (new proposal)

ALLOW requests for local reads and writes execute in the same `POST /actions` call (Requirement 31.3), and ALLOW hosted operations reserve and dispatch in that call (Requirement 32.1). So there is no separate execute call for ALLOW requests.

`POST /api/v1/governance/actions/{request_id}/execute` applies only to `AUTHORIZED` requests and runs the Execution Commit Point (Requirement 31.6) or the Dispatch Reservation (Requirement 32.2). Responses use the Primary Reason Code precedence of Requirement 33.3. A repeated call after committed success returns `ACTION_ALREADY_EXECUTED` with the outcome reference; for reads, it returns status only (Requirements 14.5 and 14.8).

### 2.3a Request status query (new proposal)

`GET /api/v1/governance/actions/{request_id}/status` returns the committed status, Primary Reason Code, and outcome reference (Requirement 31.16).

Hosted output is retrieved through a separate, repeatable Output Release Request endpoint. It performs a fresh authorization recheck on every call and never invokes the model (Requirements 32.11 and 32.13 to 32.18). Status endpoints never return output or receipts. Matching write retries return the Operation Receipt (Requirements 34.7 and 34.22).

`GET /api/v1/governance/actions/by-idempotency-key/{idempotency_key}/status` resolves the key only within the caller's own scope: current generation, authenticated integration, and authenticated requester account. Otherwise it returns the same not-found response whether or not the key exists elsewhere. It never returns governed data or model output (Requirements 34.14 to 34.16).

After a timeout, the demo agent queries status by request ID or by its retained idempotency key. It resubmits only with the same key and identical parameters (Requirements 31.17 and 34.21).

### 2.4 Retrieve audit timeline

`GET /api/v1/governance/actions/{request_id}/audit`

```json
{
  "request_id": "uuid",
  "events": [
    {
      "event_id": "uuid",
      "sequence_number": 1,
      "timestamp": "timestamp",
      "actor_type": "AGENT",
      "action": "ACTION_REQUESTED",
      "decision": null,
      "reason_code": null
    },
    {
      "event_id": "uuid",
      "sequence_number": 2,
      "timestamp": "timestamp",
      "actor_type": "SYSTEM",
      "action": "POLICY_EVALUATED",
      "decision": "REQUIRE_APPROVAL",
      "reason_code": "HUMAN_APPROVAL_REQUIRED"
    }
  ]
}
```

### 2.5 Suspension (new proposal)

`POST /api/v1/governance/suspensions` and `POST /api/v1/governance/suspensions/{id}/resume`. These accept human sessions only, with the Administrator role, or the Security Owner role scoped to that user's own use cases (Requirement 27.3). Add `POST /api/v1/governance/suspension-requests` for the Business, Data, and Legal Owners (Requirement 27.9). None of these are exposed to agents or through MCP.

## 3. Proposed repository structure

The original draft's root folder was `purposegovgate/`, which matches the current project folder.

```text
purposegovgate/
├── .kiro/
│   ├── specs/
│   │   └── purposegovgate-mvp/
│   │       ├── requirements.md
│   │       ├── design.md
│   │       └── tasks.md
│   ├── steering/
│   │   ├── product.md
│   │   ├── tech.md
│   │   ├── structure.md
│   │   ├── governance-safety.md
│   │   └── demo-boundaries.md
│   └── hooks/
│       ├── policy-engine-tests.json
│       ├── audit-immutability-check.json
│       └── secret-hygiene-check.json
├── apps/
│   └── web/
├── services/
│   └── governance-api/
├── packages/
│   ├── policy-engine/
│   ├── audit-ledger/
│   └── shared-types/
├── demo/
│   ├── fixtures/
│   └── support-refund-agent/
├── docs/
│   ├── ORIGINALITY.md
│   ├── THIRD_PARTY_NOTICES.md
│   ├── EVALUATION.md
│   └── DEMO_DATA.md
├── .env.example
├── .gitignore
├── .kiroignore
├── LICENSE
└── README.md
```

**Revision needed (unresolved):**

- The tree lists three hook files, but section 6 lists five hooks.
- Consider a location for the environment reset procedure (section 10.4), for example `scripts/reset-demo-environment` plus `docs/RESET.md`.

## 4. Framework and technology choices

The original draft chose no framework, database, or language. It mentioned TypeScript once, in the `schema-validation` hook, and implied a web app plus an API service. Technology choices are still open for `design.md`.

## 5. Proposed Kiro steering files

These files have not been created. The proposed content from the original draft follows.

`.kiro/steering/governance-safety.md`:

```markdown
# Governance safety rules

- Never allow an agent to modify its own permissions, policies, approvals, or audit records.
- Never trust an agent-declared purpose as the authoritative governance purpose.
- Always fail closed when governance context is missing, invalid, expired, or untrusted.
- Never log raw credentials, API keys, tokens, or full sensitive field values.
- Never overwrite or delete an existing audit event.
- Always bind approvals to a unique request ID and request digest.
- Never permit approval replay for another request.
- Never describe a policy decision as legal compliance.
- Use deterministic rules for permissions and policy decisions.
- Use AI only for explanations, summaries, and human-review assistance.
- Preserve the distinction between configured policy enforcement and legal compliance.
```

`.kiro/steering/demo-boundaries.md`:

```markdown
# Demonstration boundaries

- Use only synthetic, clearly labeled demonstration data.
- Do not use real customer data, real credentials, or real personal information.
- Do not execute real payments.
- Do not deploy to production systems.
- Do not send real customer communications.
- Do not claim universal agent discovery.
- Do not claim that the gateway governs traffic outside its supported integration.
- Label all demonstration fixtures as synthetic.
```

Proposed additions based on the requirements:

- Derive agent, requester, and approver identity only from authenticated context.
- UNKNOWN_OR_INCOMPLETE never executes.
- An approval never overrides a hard authorization denial.
- A requester never approves their own request.
- Revalidate inside the Execution Commit Point.
- Insert the pre-execution audit record inside that transaction before the local effect.
- Never redispatch a hosted model call automatically.
- Never claim exactly-once provider execution.
- Alerts never change permissions, policies, or suspension state.
- Approved messages go only to the local demonstration outbox.
- Never describe hashed or chained audit logs as tamper-proof.
- Retention settings are informational only.
- Never expose agent lifecycle details to the agent.
- Rule scopes use exact values or `"*"` only.
- Block execution when policy applicability can't be determined.
- Synthetic cost is never vendor billing.
- Phrase checks are heuristics.
- No automatic reset of the shared public demo.

## 6. Proposed Kiro hooks

These hooks have not been created. Create them with Kiro's hook tooling, not by hand.

| Hook | Trigger | Purpose |
|---|---|---|
| `policy-engine-tests` | After relevant policy-engine file changes | Run policy-engine unit tests |
| `audit-immutability-check` | Before commits or relevant file changes | Check that audit append-only behavior and immutability tests remain present |
| `secret-hygiene-check` | Before commit or on relevant file save | Detect obvious secrets and prevent accidental inclusion |
| `schema-validation` | After API or shared-type changes | Validate TypeScript types and API schemas |
| `demo-fixture-check` | Before commit | Ensure demo fixtures are labeled synthetic and contain no real personal data |

Mapping to Kiro triggers: the file-change hooks map to `PostFileSave`. Kiro has no git pre-commit trigger, so the "before commit" checks need either a git hook or a `PreToolUse` hook on shell commands. The original draft cited sources `[28][1202]` here. Those citation markers had no matching references and were dropped.

## 7. Proposed MCP tools

The read-only tool list from the original draft. The binding constraints are in Requirement 22.

| Tool | Purpose |
|---|---|
| `list_registered_agents` | Return registered agents and their governance status |
| `get_agent_scope` | Return approved datasets, tools, fields, operations, and expiry |
| `get_pending_approvals` | Return approval tasks for the current authorized user |
| `get_action_audit` | Return the audit timeline for a specified action request |
| `get_policy_violations` | Return active policy violations and alerts |
| `explain_decision` | Generate a plain-language explanation for a recorded decision |

The original citation markers `[1185][1190]` were dropped.

## 8. Halloween label mapping

The binding constraints are in Requirement 21. The label mapping itself is design.

| Interface area | Theme treatment |
|---|---|
| Agent registry | "Coven registry" |
| Approved scope | "Circle of reach" |
| Approval queue | "Threshold" |
| Audit trail | "Black ledger" |
| Monitoring | "Watchtower" |
| Policy violation | "Breach" |
| High-impact action | "Point of no return" |

## 9. Proposed test plan

### 9.1 Unit tests (original)

- Agent registration and validation.
- Use-case creation and risk-tier validation.
- Dataset and tool registration.
- Permission creation, expiry, and revocation.
- Policy evaluation for allow, deny, approval-required, and incomplete requests.
- Approval creation, matching, expiry, reuse prevention, and rejection.
- Audit-event creation and append-only behavior.
- Monitoring threshold logic.
- Sensitive-data redaction.

### 9.2 Integration tests (original)

- Full allow path for approved support-ticket access.
- Deny path for HR-data access.
- Approval-required path for refund request.
- Successful approval and controlled execution.
- Rejected approval.
- Expired approval.
- Approval replay prevention.
- Agent-version mismatch.
- Missing governance context.
- Unapproved tool invocation.
- Audit timeline completeness.
- Evidence export.

### 9.3 Security tests (original)

- Agent attempting to modify its own permissions.
- Agent attempting to approve its own action.
- Agent attempting to access prohibited fields.
- Agent submitting an invalid purpose.
- Agent submitting a mismatched approval digest.
- API request with missing fields.
- API request with oversized payload.
- Attempt to write directly to audit storage.
- Attempt to delete an audit event.
- Sensitive value appearing in logs or UI.

### 9.4 Proposed additional tests from the requirements

- Concurrent double execution and concurrent double approval (Requirement 14).
- Approval presented for a request with a hard denial (Requirement 12.11).
- Requester tries to approve their own request (Requirements 12.13 and 23.19).
- A single user holding all four owner roles, who is also the Requester, leaves no eligible approver (Requirement 12.15).
- An applicable policy change invalidates an approval; an unrelated change does not (Requirements 12.16, 12.17, 13.6 and 13.7).
- A resource version change between approval and execution (Requirement 13.8).
- A tampered stored Material Parameter causes a digest mismatch (Requirement 13.9).
- An audit-write failure blocks execution (Requirement 16.5).
- An identity-field mismatch (Requirement 9.4).
- An inactive use case returns USE_CASE_NOT_ACTIVE (Requirement 5.5).
- Each Monitoring Check fires at its threshold and not below it, with no permission, policy, or suspension change (Requirements 18.2 to 18.9 and 18.14).
- Suspension by a human; no suspension from an alert (Requirement 27).
- Publication writes only to the outbox, with no outbound call (Requirement 28).
- Environment reset is rejected through the web UI, API, and MCP (Requirement 29.6).
- No email, IP address, or user-agent appears in audit events (Requirement 17.5).
- Unknown agent gives AGENT_NOT_REGISTERED; draft, suspended, or retired agent gives AGENT_NOT_ACTIVE; suspended category gives ACTION_CATEGORY_SUSPENDED; inactive use case gives USE_CASE_NOT_ACTIVE; the agent-facing response contains no lifecycle details (Requirements 1.4, 10.5, 11.12, 27.5 and 27.6).
- Monitoring boundaries: 2 denials give no alert and 3 do; 200 records give no alert and 201 do; 30 tool executions give no alert and 31 do, with polling excluded; 5.00 cost units give no alert and 5.01 do; drafts of 20 and 2,000 characters pass and 19 and 2,001 fail; 19 drafts give no rate alert; 5 of 20 failing gives no alert and 6 of 20 does; a draft that fails two rules counts once (Requirement 18).
- Rule scope: a new rule with an exact match, or with `"*"`, invalidates the approval; a non-matching new rule does not; a documentation-only edit does not; a partial wildcard is rejected on save; an applicability evaluation error blocks execution (Requirement 30).
- Suspension: a Security Owner acting on another use case is rejected; a Business Owner can only submit a request; resuming does not revive expired or invalidated approvals (Requirement 27).
- Reset: maintenance mode rejects new work and pending execution; skipping the export requires explicit confirmation (Requirement 29).
- Suspension invalidates unconsumed approvals and pending tasks in scope; another category's approvals remain valid; resumption leaves them invalidated, and revalidation returns APPROVAL_INVALIDATED; an execution committed before the suspension keeps its records (Requirements 27.13 to 27.16 and 13.13).
- Blocked request: the reviewer has no release control; clean re-evaluation with a valid approval lifts the block and revalidation still runs; clean re-evaluation after expiry gives DENIED and no revival; an applicable change gives INVALIDATED; repeated indeterminate results stay blocked (Requirements 30.9 to 30.15).
- Phrase list: "Your Refund Has Been Issued" matches; "refund issued" does not; a draft matching two phrases counts once; a negated sentence matches and is shown as a known false positive (Requirements 18.8 and 18.24 to 18.26).
- Reset drain: if Quiescence isn't reached by the timeout, the reset aborts with no teardown. A persisted OUTCOME_UNKNOWN alone doesn't count as Quiescence while its worker or callback can still write or release (Requirements 29.16 and 29.17).
- Commit point: a fault injected after the intent insert and before commit leaves no fixture row and no success evidence, and the approval stays unconsumed. A retry after a confirmed transient rollback succeeds once. Repeating a call after success gives ACTION_ALREADY_EXECUTED and no second row (Requirements 14.1, 14.5, 31.6 to 31.9).
- Serialization: race a suspension against a commit point; in every interleaving, either the execution committed first and is left unchanged, or it is denied with AGENT_NOT_ACTIVE (Requirements 13.14, 13.15 and 27.16).
- Hosted: no retry is triggered by the SDK or transport; a crash after the reservation leads to OUTCOME_UNKNOWN with no redispatch; a late result is appended and never released; a release recheck after suspension gives OUTPUT_WITHHELD (Requirements 32.4 to 32.10).
- Approval: an APPROVE on an expired, invalidated, or already-decided task is rejected with the matching code; an ineligible user gets APPROVER_NOT_ELIGIBLE; a SENSITIVE parameter gives APPROVAL_PARAMETERS_NOT_VISIBLE (Requirements 12.5, 12.19, 12.20 and 33.2).
- Requester session: a forged, expired, or wrongly bound reference, or a bare user ID, gives GOVERNANCE_CONTEXT_INCOMPLETE (Requirements 9.11, 9.12 and 10.11).
- Precedence: a request matching several deny rules returns the first in order and records all of them as Findings; monitoring fires on a secondary Finding (Requirements 18.3, 18.27 and 33).
- After abort: the System stays in maintenance mode and keeps rejecting new work; exit only on an explicit audited operator command; after exit, a previously pending request is not executed until a new explicit call passes revalidation, and invalidated approvals stay invalidated (Requirements 29.18 to 29.21).
- Stale execution: a suspension, revocation, policy change, or expiry committed just before execution is reflected in revalidation (Requirement 13.14).

### 9.5 Demonstration test cases

| Test ID | Scenario | Expected result | Requirement |
|---|---|---|---|
| `TC-001` | Approved support-ticket access | `ALLOW` | 23.5 |
| `TC-002` | HR-record access | `DENY` | 23.7 |
| `TC-003` | Refund request without approval | `REQUIRE_APPROVAL` | 23.8 |
| `TC-004` | Refund request after valid approval | `ALLOW` | 23.9 |
| `TC-005` | Approval used for a different request | `DENY` | 23.10, 14.4 |
| `TC-006` | Expired approval | `DENY` | 23.11, 13.5 |
| `TC-007` | Unapproved tool invocation | `DENY` | 23.12 |
| `TC-008` | Prohibited field request | `DENY` | 23.13 |
| `TC-009` | Missing governance context | `UNKNOWN_OR_INCOMPLETE` | 23.14 |
| `TC-010` | Repeated denied HR access attempts | Monitoring alert created | 23.15, 18.2 |
| `TC-011` | Audit export | Complete evidence bundle generated | 23.16, 19 |
| `TC-012` | Approved support query after refund denial | `ALLOW` | 23.17 |
| `TC-013` (proposed) | Requester approves own refund | Rejected, `REQUESTER_CANNOT_APPROVE` | 23.19 |
| `TC-014` (proposed) | Publish draft without approval, then with approval | `REQUIRE_APPROVAL`, then outbox entry only | 28.3, 28.4 |
| `TC-015` (proposed) | A local write commits but the response is lost; the caller resubmits with the same key and parameters, or looks up status by key | `ACTION_ALREADY_EXECUTED` with the original request ID and outcome; exactly one fixture row | 34.3, 34.6, 34.7, 34.14 |
| `TC-016` (proposed) | Two simultaneous submissions with the same key and parameters | Exactly one request and one effect; the other gets `ACTION_IN_PROGRESS` or the original result | 34.4, 34.6, 34.7, 34.9 |
| `TC-017` (proposed) | The same key is reused with a changed amount or target | `IDEMPOTENCY_KEY_CONFLICT`; no evaluation, no effect | 34.5 |
| `TC-018` (proposed) | Two different authenticated requesters, or two integrations, use the same key | Two independent requests; neither lookup reveals the other's request | 34.2, 34.14, 34.15 |
| `TC-019` (proposed) | The requester's session is refreshed between submission and retry | Same scope; the retry and the lookup resolve to the original request | 34.2, 34.14 |
| `TC-020` (proposed) | A completed read is retried with the same key | Status and outcome reference only; no records returned | 34.8, 14.8 |
| `TC-021` (proposed) | A hosted model call has an unknown outcome and is retried with the same key | `OUTCOME_UNKNOWN` reported as uncertain; no second dispatch | 34.12, 32.4, 32.8 |
| `TC-022` (proposed) | After a reset, a request, lookup, or session reference from the old generation | `ENVIRONMENT_GENERATION_MISMATCH`; nothing evaluated or executed | 34.19, 29.26, 9.11 |
| `TC-023` (proposed) | Mapping storage is unavailable or its state uncertain at submission | Response-only rejection; no request, no effect | 34.13 |
| `TC-024` (proposed) | Refund commits; matching retry repeated | Same redacted Operation Receipt; one fixture row | 34.7, 14.5 |
| `TC-025` (proposed) | Matching write retry after the Permission is revoked | Status metadata only; no receipt | 34.22 |
| `TC-026` (proposed) | Release response lost, then authorized retrieval | Same stored output; no new provider dispatch | 32.13, 32.14 |
| `TC-027` (proposed) | Retrieval after revocation or suspension | Output withheld | 32.13, 33.4 |
| `TC-028` (proposed) | Retrieval during maintenance | Blocked; no output | 29.10, 32.11 |
| `TC-029` (proposed) | Every release attempt | Audit evidence recorded before any output; no client-receipt claim | 32.16, 32.17 |
| `TC-030` (proposed) | Unknown model outcome, retried and retrieved | No redispatch; no output | 32.8, 32.15, 34.12 |
| `TC-031` (proposed) | Completed dataset read retried | Status only | 14.8, 34.8 |
| `TC-032` (proposed) | Confirmed denial on first model-output release, then authorization restored | OUTPUT_WITHHELD stays permanent; no output | 32.10, 33.4 |
| `TC-033` (proposed) | Undetermined applicability at release | POLICY_APPLICABILITY_UNKNOWN; one attempt withheld; status unchanged; finding routed; later complete recheck can release | 33.4 |
| `TC-034` (proposed) | Lock timeout, deadlock, policy-engine or audit-write failure during release | Rollback; no output; status and stored output unchanged | 32.16, 32.19 |

## 10. Project delivery checklists

These are project and hackathon deliverables, not system behavior (DEC-7). User-visible runtime and quality behavior stays in the requirements.

### 10.1 Definition of done (original)

- A user can register an agent, use case, dataset, and tool.
- A user can define least-privilege permissions.
- The action gateway evaluates requests deterministically.
- The system returns `ALLOW`, `DENY`, `REQUIRE_APPROVAL`, or `UNKNOWN_OR_INCOMPLETE`.
- High-impact actions require human approval.
- Approvals are bound to a unique request and cannot be replayed.
- Every action creates an append-only audit trail.
- The dashboard displays inventory, approvals, decisions, alerts, and audit history.
- The demonstration workflow runs end to end.
- All required unit, integration, and security tests pass.
- The application is deployed and accessible through a working URL.
- The repository is public, licensed, and contains the root `/.kiro` directory.
- The demonstration video is under three minutes and shows the working application.
- Documentation clearly states limitations and avoids unsupported compliance claims.

Hosting the demonstration app at a working URL is a delivery step. It is separate from the excluded "production deployment execution", which refers to the agent executing DEPLOYMENT operations (Requirement 24.5).

### 10.2 Submission readiness (original)

- The project is newly created during the Kiroween 2026 submission period.
- The repository is public on GitHub.
- The repository has a visible approved open-source license.
- The root `/.kiro` directory is committed and not ignored.
- The application is live and accessible through a working URL.
- The demonstration video is public, under three minutes, and shows the working application.
- The submission explains how Kiro was used.
- The demo uses only synthetic data.
- No real credentials, customer data, payment execution, or production deployment is included.
- All third-party dependencies and assets are disclosed.
- The final submission is completed before the deadline.

The original citation markers `[107][528]` were dropped. Check the official Kiroween rules page before submission.

### 10.3 Documentation deliverables (moved from requirements)

- **Repository walkthrough (original AC-12; it was criterion 23.20 in the first refactoring round, and that number now belongs to the INTERNAL-classification criterion):** written repository instructions that let a reviewer reproduce the full demonstration workflow, including the separate Requester and Business Owner demo accounts and the secondary outbox scenario.
- **Originality document (original "Originality and disclosure", formerly Requirements 25.5 and 25.6):** `docs/ORIGINALITY.md`, created before implementation begins. It documents the product's specific contribution; known overlapping products and capabilities; features deliberately excluded to avoid duplication; open-source libraries, templates, datasets, and assets used, with licenses for every third-party dependency; the distinction between PurposeGovGate and existing governance platforms; and the distinction between configured policy enforcement and legal compliance. It must contain this novelty statement:

  > PurposeGovGate combines a registered agent inventory, purpose-bound least-privilege permissions, pre-execution policy enforcement, human approval for high-impact actions, append-only audit evidence, and operational monitoring in one focused agent-governance workflow. It does not claim to invent agent identity, authorization, audit logging, or AI governance.

- **Performance results (formerly part of Requirement 26.4):** measure the targets in Requirement 26 after implementation and report the measured results, for example in `docs/EVALUATION.md`.
- **Limitations statement:** the in-app view is Requirement 25.4. The README should repeat the same limitations.

### 10.4 Environment reset procedure (proposed, Requirement 29)

The procedure is documented and operator-only. A proposed outline:

1. Run it only from a shell with direct access to the hosting environment. It is not exposed through the web UI, the Gateway, the Supported Integration, the normal application APIs, or MCP (Requirement 29.5).
2. Enter Reset Maintenance Mode together with its audit event. If the event can't be written, the reset doesn't start (Requirement 29.9). From then on, new action requests, approval decisions, governance mutations, execution attempts, and output releases are rejected with `ENVIRONMENT_RESET_IN_PROGRESS` (Requirement 29.10). Only the operations in Requirement 29.22 continue.
3. Wait, up to the configured drain timeout, for Quiescence (Requirement 29.11). Quiescence means no commit-point transaction is open, no hosted operation is `DISPATCHED` within its model timeout, and every worker and callback that could mutate state or release output is stopped. A persisted `OUTCOME_UNKNOWN` is not proof that the provider stopped processing (Requirement 29.17). If Quiescence can't be established, abort before any teardown, list the blocking requests, workers, or callbacks, and record an audit event (Requirement 29.16). Cancelling after maintenance entry is also an abort (Requirement 29.24). The timeout value is a design decision.

   After an abort, the System stays in Reset Maintenance Mode (Requirement 29.18). The operator inspects the blocking requests and their outcomes or uncertain status from the operator procedure (Requirement 29.19). The System leaves maintenance mode only on an explicit operator command, which is audited (Requirement 29.20). Leaving maintenance mode starts no pending execution, replays nothing, and revives no invalidated or expired approval (Requirement 29.21). Any further work needs a new explicit call, which goes through full revalidation.
4. Once Quiescence is established, the procedure recommends a Pre-Reset Evidence Export: redacted Evidence Bundles for all action requests plus the redacted audit events, labeled synthetic, with every `DISPATCHED`, `OUTCOME_UNKNOWN`, or unrecorded outcome marked explicitly. The operator either takes the export or explicitly confirms skipping it, for example by typing a confirmation phrase. A failed export aborts the reset unless the operator explicitly skips (Requirements 29.12, 29.13 and 29.23).

   Documentation must state that a reset cannot recall inputs already sent to a model provider and cannot guarantee that provider-side processing is cancelled (Requirement 29.25).
5. Stop the application.
6. Drop and recreate the whole demonstration database, or delete the whole demo data volume. Never delete individual audit events.
7. Reload the synthetic Demonstration Fixtures and demo accounts.
8. Start the application with a new, never-reused Environment Generation identifier. The first audit event records the reset, its UTC time, and the new generation (Requirements 29.7 and 29.26). Requests, lookups, and session references from the old generation are rejected with `ENVIRONMENT_GENERATION_MISMATCH` (Requirement 34.19).
9. Note the reset, and whether an export was taken, in a demo run log kept outside the application.

**Safe handling of exported evidence (Requirement 29.14):**

- Store the export outside the repository. Add the export path to `.gitignore` and `.kiroignore`.
- Never upload it to public locations, including the public demo host, issue trackers, and the submission video.
- Restrict access to authorized reviewers.
- Delete it when it is no longer needed.
- Even though the data is synthetic and redacted, treat it as internal governance evidence.

**Shared public demonstration environment (Requirement 29.15):** no cron job, scheduled task, or deploy hook may run the reset. Every reset is an explicit operator invocation.

The reset destroys the previous environment's audit history. This is acceptable only because all data is synthetic, and documentation must say so.

**Revision needed (unresolved; see section 13 for the proposed preference):**

- The export schema.
- The operator's storage location.
- The drain timeout value.
- The operator command and output format for inspecting blocking requests (Requirement 29.19).

Behavior after an aborted reset is resolved by Requirements 29.18 to 29.21 (FIN-6).

## 11. Traceability matrix (original ID → revised requirement)

This is a reference aid. Each revised requirement also lists its sources under **Traceability**.

| Original item | Revised requirement |
|---|---|
| Product identity, vision, target users, value proposition, principles | Introduction |
| PRIN-1 Fail closed | 10.4, 11.3, 11.5, 11.8, 13.4, 16.5, 27.1 |
| PRIN-2 Agent-declared purpose not trusted | 8.6, 8.7, 9.1 to 9.3, 9.11 |
| PRIN-3 Least privilege | 8 |
| PRIN-4 Human accountability | 6, 12 |
| PRIN-5 Explain every decision | 11.9, 11.10, 20.2 |
| PRIN-6 Preserve audit history | 16, 29.3 |
| PRIN-7 AI separate from decisions | 11.2, 11.11, 22.4 |
| PRIN-8 No unsupported compliance claims | 7.8, 7.9, 19.3, 25 |
| SCOPE-1 Agent inventory | 1, 6 |
| SCOPE-2 Use-case registry | 5, 2.9 |
| SCOPE-3 Risk classification | 7 |
| SCOPE-4 Dataset registry | 3 |
| SCOPE-5 Tool registry | 4, 2 |
| SCOPE-6 Least-privilege permissions | 8 |
| SCOPE-7 Action gateway | 10, 11 |
| SCOPE-8 Human approval workflow | 12, 13, 14 |
| SCOPE-9 Audit trail | 15, 16 |
| SCOPE-10 Monitoring | 18 |
| SCOPE-11 Governance dashboard | 20 |
| SCOPE-12 Evidence export | 19 |
| Out of scope for MVP | Introduction (MVP boundaries, future capabilities), 2.8, 2.11, 18.14, 18.17, 24, 25, 27.7 |
| Demonstration use case | 23 (primary), 28 (secondary), 24 |
| FR-INV-01, 02, 04 to 07 | 1 |
| FR-INV-03 | 6 |
| FR-UC-01 to 06 | 5 |
| FR-RISK-01, 02, 04 to 07 | 7 |
| FR-RISK-03 | 6.2 (strengthened to all four owners; see section 12) |
| FR-DATA-01 to 03, 05 to 07 | 3 |
| FR-DATA-04 | 8.5 |
| FR-TOOL-01 to 03, 05 to 07 | 4 |
| FR-TOOL-04 | 7.4 |
| FR-PERM-01 to 08, 10 | 8.1 to 8.8, 8.11 |
| FR-PERM-09 | 8.10 |
| FR-GATE-01 to 03, 07 to 09 | 10 |
| FR-GATE-04 to 06 | 11 |
| FR-GATE-10 | 9.3, 9.5 |
| FR-APPR-01 to 07, 10 | 12 |
| FR-APPR-08 | 12.4, 12.5, 12.13 (extended to the Requester) |
| FR-APPR-09 | 14.3, 14.4 |
| FR-APPR-11 | 11.7, 13.2 |
| FR-AUDIT-01 to 07, 09 | 15 |
| FR-AUDIT-08 | 16.1, 16.2, 29.3 |
| FR-AUDIT-10, 11 | 19 |
| FR-MON-01 | 18.2 |
| FR-MON-02 | 18.3 |
| FR-MON-03 | 18.4 |
| FR-MON-04 | 18.5 |
| FR-MON-05 | 18.6 |
| FR-MON-06 | 18.7 |
| FR-MON-07 | 18.8, 18.9 |
| FR-MON-08, 09 | 18.11 |
| FR-MON-10 | 18.12 |
| FR-MON-11 | 18.13 |
| RULE-01 | 10.5 (unknown agent, AGENT_NOT_REGISTERED); 1.4, 27.5 (registered but not active, AGENT_NOT_ACTIVE) |
| RULE-02 | 10.6 |
| RULE-03 | 8.7 |
| RULE-04 | 8.3, 8.12 |
| RULE-05 | 8.5 |
| RULE-06 | 8.4, 8.12 |
| RULE-07 | 12.1 |
| RULE-08 | 12.6, 14.4 |
| RULE-09 | 14.3 |
| RULE-10 | 13.5 |
| RULE-11 | 10.4, 10.11 |
| RULE-12 | 18.2 to 18.9 (alert part); automatic suspension superseded by 18.14 and 27 |
| NFR-SEC-01, 02, 09, 10 | 9.6, 9.7, 9.9, 9.10 |
| NFR-SEC-03 | 8.10, 9.8 |
| NFR-SEC-04 to 06 | 17 |
| NFR-SEC-07, 08 | 10.3 |
| NFR-REL-01 | 11.8 |
| NFR-REL-02, 04 | 16.5, 16.6 |
| NFR-REL-03 | 13.10 |
| NFR-REL-05 | 15.8 |
| NFR-AUD-01 | 16 |
| NFR-AUD-04 | 29.1, 29.2 (superseded: retention informational only) |
| NFR-AUD-02, 03, 05 | 10.7, 15 |
| NFR-UX-01, 03, 04, 07 | 20 |
| NFR-UX-02 | 11.10 |
| NFR-UX-05, 06 | 21.1, 21.2 |
| NFR-PERF-01 to 03 | 26 (reporting moved to section 10.3) |
| User interface requirements | 1.7, 12.12, 15.9, 20 |
| Halloween interface direction (constraints) | 21; label mapping in section 8 |
| Data model | Section 1 |
| API contracts | Section 2 |
| Testing requirements | Section 9 |
| Repository structure | Section 3 |
| Steering rules | Section 5; restated as requirements in 8, 9, 12, 16, 17, 24, 25 |
| Hooks | Section 6 |
| MCP tools | 22; tool list in section 7 |
| AC-01 | 23.5 |
| AC-02 | 23.7 |
| AC-03 | 12.1, 23.8 |
| AC-04 | 12.7, 23.9 |
| AC-05 | 15.10 |
| AC-06 | 14.4, 23.10 |
| AC-07 | 13.5, 23.11 |
| AC-08 | 10.4, 23.14 |
| AC-09 | 18.2, 23.15 |
| AC-10 | 16.2 |
| AC-11 | 19.2 |
| AC-12 | Section 10.3 (moved, DEC-7) |
| Definition of done, submission readiness | Sections 10.1, 10.2 |
| Originality and disclosure | Section 10.3 (moved, DEC-7) |

Review decisions:

| Decision | Requirements |
|---|---|
| DEC-1 Human-controlled suspension | 18.14, 27 |
| DEC-2 Owners, multi-role, requester separation | 6.2, 6.6, 6.7, 9.11, 10.11, 12.4, 12.13 to 12.15, 13.2, 23.18, 23.19 |
| DEC-3 Secondary publication scenario, local outbox | 23.2, 23.3, 24.4, 28 |
| DEC-4 Applicable policy changes, revalidation, fresh requests | 12.11, 12.16 to 12.18, 13 |
| DEC-5 Retention metadata, identity minimization, reset | 16.8 to 16.10, 17.5, 17.6, 25.5, 29 |
| DEC-6 USE_CASE_NOT_ACTIVE | 5.5, 5.10 |
| DEC-7 Delivery items in notes | Section 10; 23, 25, 26 traceability lines |
| REV-1 Asset-to-use-case relationships | 2.9, 2.10, 5.9, 8.12 |
| REV-2 Recorded inventory, not discovery | Introduction, Glossary, 2.8, 2.11, 25.4 |
| REV-3 Mandatory versus future capabilities | Introduction |
| REV-4 Exact monitoring checks | 18.1 to 18.9, 18.15, 18.16 |
| REV-5 Hash or chain is not tamper-proof | 16.9, 16.10, 25.4 |
| REV-6 Unresolved notes not approved | Banner and "Revision needed (unresolved)" labels in this file |
| CLAR-1 Agent lifecycle reason codes | Glossary (Reason Code), 1.4, 10.5, 11.12, 11.13, 27.5, 27.6 |
| CLAR-2 Monitoring defaults | 18.1, 18.2, 18.5 to 18.11, 18.19 to 18.23 |
| CLAR-3 Policy applicability | Glossary (Rule Scope, Enforcement Content, Rule Revision, Rule Applicability, Applicable Policy Change), 12.16, 12.17, 13.6, 13.7, 13.12, 30 |
| CLAR-4 Suspension roles | 27.3, 27.8 to 27.12 |
| CLAR-5 Evidence before reset | 29.5, 29.9 to 29.15 |
| FIN-1 Suspension invalidates approvals | 13.6, 13.13, 27.13 to 27.16 |
| FIN-2 Blocked-request recovery | 30.9, 30.10, 30.12 to 30.15 |
| FIN-3 Demonstration phrase list | 18.8, 18.21, 18.24 to 18.26 |
| FIN-4 Reset drain safety | 29.11, 29.16, 29.17 |
| FIN-5 Design handoff | 13.14; section 13 of this file |
| FIN-6 Behavior after an aborted reset | 29.16, 29.18 to 29.21 |
| AR-B1 Request lifecycle | Glossary (Action Request Status, Approval Task Status, Approval Status), 31.1, 31.2, 31.13, 31.14; section 14 |
| AR-B2 Execution definition and local effects | Glossary (Execution, Local Governed Write and Read), 14.1, 31.3 to 31.7, 32 |
| AR-B3 Commit point | Glossary (Execution Commit Point, Execution Evidence), 13.11, 14.2, 16.4, 16.5, 31.6, 31.7 |
| AR-B4 Stale ALLOW decisions | 13.1, 27.17, 31.3 |
| AR-B5 Decisions on non-PENDING tasks | 12.4, 12.20, 14.7 |
| AR-B6 Requester identity | 9.11, 9.12, 10.11 |
| AR-B7 Status paths out of ACTIVE | 27.13, 27.14, 27.17, 27.19, 27.20 |
| AR-B8 Approver visibility | 12.3, 12.19, 12.21, 23.20 |
| AR-B9 Audit-write failure | 10.10, 10.12, 15.13, 16.5, 16.7, 16.11, 16.12 |
| AR-B10 Lifecycle disclosure in decisions | 11.9, 11.10 |
| AR-B11 Initial Decision vs. ALLOW after approval | 11.1, 11.15, 23.9 |
| AR-C1 Reason-code precedence | 33 |
| AR-C2 Final state after failure | 31.9 to 31.12; Glossary (FAILED) |
| AR-C3 Concurrent attempts | 14.6, 14.9 |
| AR-C4 Approver eligibility and owner changes | 6.8, 12.4, 12.5, 12.22, 13.10 |
| AR-C5 Blocked requests | 30.9, 30.12 to 30.14, 30.16, 30.17 |
| AR-C6 Reset ordering and failure | 29.9 to 29.13, 29.22 to 29.24 |
| AR-C7 Operator identity | Glossary (Operator), 15.3, 29.20 |
| AR-C8 Hosted model calls | 24.4, 32 |
| AR-C9 Public demo accounts | 23.18, 24.10 |
| AR-C10 Server time | 31.15 |
| AR-C11 Third-denial demo | 23.15 |
| AR-C12 Suspension and ALLOW requests | 27.17, 31.3 |
| AR-C13 Draft inputs for monitoring | 18.8, 18.28 |
| AR-N1 to AR-N10 | Section 13 items 4 to 10; 19.7 (AR-N3); 11.14 (AR-N4); 25.4 (AR-N5); 12.23 (AR-N10); Glossary (AR-N9) |
| AP-U1 Same-call ALLOW execution | 11.7, 23.5, 31.3 to 31.5, 32.1 |
| AP-U2 New approval codes | Glossary (Reason Code), 12.5, 12.19, 12.20, 33.2 |
| AP-U3 Status-only read replay | 14.8 |
| AP-U4 Quiescence and unknown outcomes | Glossary (Quiescence), 19.7, 29.11, 29.13, 29.16, 29.17, 29.25 |
| AP-U5 Results during maintenance | 29.21, 29.22, 32.11 |
| AP-U6 INTERNAL refund parameters | 12.3, 12.19, 12.21, 23.20 |
| AP-U7 Failure, retry, reconciliation | 14.5, 31.5, 31.8 to 31.12, 31.14 |
| AP-U8 Durable evidence and storage outages | 10.10, 10.12, 15.11, 15.13, 16.11, 16.12, 25.4 |
| AP-U9 Requester Session References | 9.11, 9.12, 10.11 |
| AP-E8 Serialization order | 13.14, 13.15, 27.16 |
| AP-HOST Hosted-call corrections | 32.1 to 32.12, 25.4 |
| AP-MON Monitoring on Findings | 15.12, 18.3, 18.4, 18.27, 33.6, 33.7 |
| DES-D1 Material Parameters clarification | Glossary (Material Parameters) |
| DES-M1 Operation Receipt on retries | Glossary (Operation Receipt), 14.5, 34.7, 34.22 |
| DES-M2 Repeatable stored-output release | Glossary (Output Release Request), 25.4, 32.11, 32.13 to 32.18, 34.12 |
| DES-B1 Release recheck outcomes (planning blocker B1, option a) | 32.10, 32.19, 33.4; tests H-11 to H-14, TC-032 to TC-034 |
| AP-IDEM Idempotent intake and environment generations | Glossary (Idempotency Key, Idempotency Scope, Idempotency Mapping, Environment Generation, Correlation ID, Reason Code, Response-Only Result), 9.11, 10.2, 29.26, 31.4, 31.16, 31.17, 33.1, 33.3, 34; tests TC-015 to TC-023 |

## 12. Change log and superseded criteria

### 12.1 Superseded or changed original items

| Original item | Original wording (short) | Now | Reason |
|---|---|---|---|
| RULE-12 | Alert "may suspend the affected action category pending review" | 18.14, 27 | DEC-1: suspension is human-only |
| FR-RISK-03 | "At least one accountable owner" | 6.2 (all four owners before activation) | DEC-2 |
| FR-APPR-08 | Agent cannot approve its own action | 12.4, 12.5, 12.13 (also the human Requester) | DEC-2 |
| NFR-AUD-04 | "Retain audit events according to a configurable retention period" | 29.1, 29.2 (informational metadata, enforcement deferred) | DEC-5 |
| AC-12 | Demo replayable from repository instructions | Section 10.3 | DEC-7 |
| Originality and disclosure | Originality document and novelty statement | Section 10.3 | DEC-7 |
| Demo workflow | One flow covering all steps | 23 primary, 28 secondary | DEC-3 |

### 12.2 Superseded criteria from the first refactoring round

| First-round criterion | First-round wording (short) | Now | Reason |
|---|---|---|---|
| 5.5 | Inactive use case → PURPOSE_NOT_APPROVED | 5.5 → USE_CASE_NOT_ACTIVE; 5.10 added | DEC-6 |
| 12.4 | Routed Accountable Owner may decide | Adds "is not the Requester" | DEC-2 |
| 12.11 | Approval cannot override listed denials | Cannot override any Hard Authorization Denial | DEC-4 |
| 13.1 | Recheck agent, use case, permissions, policy | Adds suspension and resource versions | DEC-4 |
| 13.3 to 13.7 | Renumbered as 13.4, 13.5, 13.10, 13.11; old 13.5 replaced | New 13.3, 13.6 to 13.9 | DEC-4 |
| 13.5 | Any Policy Version change → APPROVAL_POLICY_CHANGED | 13.6 (applicable change only), 13.7 (unrelated change ignored) | DEC-4 |
| 16.8 | "Record a configured audit retention period" | 16.8 (no deletion), 29 (informational retention) | DEC-5 |
| 16.9 | Not tamper-proof | Adds "permanently immutable"; 16.10 adds the hash-chain rule | DEC-5, REV-5 |
| 18.1 to 18.7 | Generic configured thresholds | 18.1 to 18.9 with check IDs, inputs, defaults | REV-4 |
| 18.8 to 18.13 | Alert fields, status, no remediation, claims, empty state | 18.10 to 18.18 | DEC-1, REV-4 |
| 18.11 | No automatic suspension or remediation | 18.14 (alerts never change permissions, policy, status, suspension, approvals) and 27 | DEC-1 |
| 23.18, 23.19 | Publication to customer_messages_demo | 28.3, 28.4 | DEC-3 |
| 23.20 | Repository instructions | Section 10.3 | DEC-7 |
| 23.18, 23.19 (new) | n/a | Separate Requester and approver demo accounts | DEC-2 |
| 25.4 | "Include documentation stating limitations" | In-application limitations view | DEC-7 |
| 25.5, 25.6 | Originality document and novelty statement | Section 10.3; new 25.5 forbids retention-readiness claims | DEC-5, DEC-7 |
| 26.4 | "The project SHALL report measured results" | 26.4 (UI shows only measured figures); reporting in section 10.3 | DEC-7 |

### 12.3 Criteria changed in the clarification round

Requirement and criterion numbers were preserved; new criteria were appended.

| Criterion | Previous wording (short) | Now | Reason |
|---|---|---|---|
| 1.4 | Non-active agent → AGENT_NOT_REGISTERED | Registered DRAFT, SUSPENDED, or RETIRED agent → AGENT_NOT_ACTIVE | CLAR-1 |
| 10.5 | No ACTIVE registered agent → AGENT_NOT_REGISTERED | No registered agent at all → AGENT_NOT_REGISTERED | CLAR-1 |
| 27.5 | Suspended agent → AGENT_NOT_REGISTERED | AGENT_NOT_ACTIVE | CLAR-1 |
| 27.6 | Suspended category | Applies to ACTIVE agents | CLAR-1 |
| 11.12, 11.13 | n/a | Lifecycle details hidden from agents | CLAR-1 |
| 18.1 | Defaults stated | Defaults labeled as demonstration defaults | CLAR-2 |
| 18.2 | "At least 3" denials for the same resource and operation | Third denial for the same agent, resource, and operation in a rolling 10 minutes | CLAR-2 |
| 18.5 | Records returned | Records successfully returned | CLAR-2 |
| 18.6 | Tool-invocation requests | Started tool executions; polling and evaluation-only requests excluded | CLAR-2 |
| 18.7 | Synthetic estimate, or cost reported by the integration | Synthetic estimate only; reported-cost input removed | CLAR-2 (no presenting cost as vendor billing) |
| 18.8 | Length bounds, prohibited phrases, required-disclaimer check | Inclusive length range and versioned phrase list; disclaimer check removed (now a display label, 18.22); a draft counts once | CLAR-2 |
| 18.9 | Over 25% of the last 20 | Only after 20 drafts exist; 6 of 20 fires | CLAR-2 |
| 18.10 | Same check, agent, and resource while open | Adds operation and "condition continues"; updates observed values | CLAR-2 |
| 18.11 | Threshold and window | Adds configuration version and observed value | CLAR-2 |
| 18.19 to 18.23 | n/a | Synthetic-cost label, versioned heuristic phrase list, preview label | CLAR-2 |
| 12.16, 12.17, 13.6, 13.7 | Applicability defined only in the glossary | Determined under Requirement 30 | CLAR-3 |
| 13.12 | n/a | Unknown applicability blocks execution | CLAR-3 |
| Glossary: Policy, Rule Revision, Applicable Rule Set, Applicable Policy Change | Rule Revision incremented on any change; scope matched on use case, resource, and operation | Six-field scope, exact value or "*"; documentation edits excluded; permission changes included | CLAR-3 |
| 27.3 | Administrator or Security Owner of the affected use case | Security Owner limited to their own use cases | CLAR-4 |
| 27.8 | Control to suspend | Also allows submitting a Suspension Request | CLAR-4 |
| 27.9 to 27.12 | n/a | Suspension Requests, rejection outside scope, no revival on resume | CLAR-4 |
| 29.5 | Not exposed through the Gateway, web, integration, or MCP | Adds normal application APIs | CLAR-5 |
| 29.9 to 29.15 | n/a | Maintenance mode, drain, recommended export with explicit skip, redaction, handling guidance, no automatic public reset | CLAR-5 |

Added: Requirement 30 (Policy Rule Scope and Applicability). New reason codes: AGENT_NOT_ACTIVE, POLICY_APPLICABILITY_UNKNOWN, ENVIRONMENT_RESET_IN_PROGRESS. New request status: BLOCKED_PENDING_REVIEW.

### 12.4 Criteria changed in the final-decisions round

| Criterion | Previous wording (short) | Now | Reason |
|---|---|---|---|
| 13.6 | Applicable change or any INVALIDATED status → APPROVAL_POLICY_CHANGED | Only invalidation caused by an applicable policy change | FIN-1 |
| 13.13 (new) | n/a | Other invalidation, including suspension → APPROVAL_INVALIDATED | FIN-1 |
| 13.14 (new) | n/a | No-stale-execution guarantee | FIN-5 |
| 18.8 | Draft counts once | Counts once regardless of how many rules or phrases matched | FIN-3 |
| 18.21 | "Heuristic" label | Heuristic review signal for premature refund-completion language; no claim of factual-error proof | FIN-3 |
| 18.24 to 18.26 (new) | Phrase list contents unresolved | demo-phrases-v1, literal case-insensitive matching, false-positive and false-negative statement | FIN-3 |
| 27.13 to 27.16 (new) | Suspension left approvals active | Suspension invalidates unconsumed approvals in scope; fresh request after resume; completed executions untouched | FIN-1 |
| 29.11 | Wait for in-progress executions | Wait up to a configured drain timeout | FIN-4 |
| 29.16, 29.17 (new) | n/a | Abort on drain timeout; no teardown while status is uncertain | FIN-4 |
| 29.18 to 29.21 (new) | After-abort state unresolved | Stay in maintenance mode; operator inspection; explicit, audited exit; no automatic restart, replay, or revival | FIN-6 |
| 30.9 | Reviewer may invalidate or re-evaluate | Adds: no manual release control | FIN-2 |
| 30.10 | Apply criteria 4 to 7 to the result | Record result; handle only under 30.12 to 30.15 | FIN-2 |
| 30.12 to 30.15 (new) | n/a | Conditional unblock, invalidation, no revival, indeterminate stays blocked | FIN-2 |

New reason code: APPROVAL_INVALIDATED. Requirement 30 criterion 11 kept its number; the new criteria 12 to 15 follow it.

### 12.5 Added requirements

- Requirement 27: Human-Controlled Suspension (DEC-1, refined by CLAR-4).
- Requirement 28: Customer-Message Publication Demonstration, secondary (DEC-3).
- Requirement 29: Audit Retention Metadata and Demonstration Environment Reset (DEC-5, refined by CLAR-5).
- Requirement 30: Policy Rule Scope and Applicability (CLAR-3).
- Requirement 31: Execution Commit Point and Action Request Lifecycle (analysis review).
- Requirement 32: Hosted Model Operations (analysis review).
- Requirement 33: Reason-Code Precedence and Findings (analysis review).

New reason codes: USE_CASE_NOT_ACTIVE, ACTION_CATEGORY_SUSPENDED, REQUESTER_CANNOT_APPROVE, RESOURCE_VERSION_CHANGED, REQUEST_PARAMETERS_CHANGED.

### 12.6 Consolidated correction pass (analysis review)

Requirement numbers were preserved. New criteria were appended, except where a criterion was rewritten in place as listed.

| Criterion | Previous wording (short) | Now | Reason |
|---|---|---|---|
| Glossary: Execution | "performing, or releasing for the Supported Integration to perform" | The System performs local operations itself; hosted dispatch is separate | AR-B2 |
| Glossary: Approval Status | Mixed task and approval states | Separate Approval Task Status and Approval Status | AR-N9 |
| Glossary: Pre-Execution Audit Record | Durably stored before Execution starts | Inserted inside the commit-point transaction, durable together with the effect | AP proposal A |
| 9.11 | Requester relayed by the integration | Validated System-issued Requester Session Reference | AR-B6, AP-U9 |
| 10.3 | Always record an Audit Event | When the audit store is writable | AP-U8 |
| 10.10 | Record every request | Durably record every accepted request and Decision before returning | AP-U8 |
| 10.11 | Requester missing | Reference missing or failing validation | AP-U9 |
| 11.1 | Exactly one Decision | Exactly one initial Decision | AR-B11 |
| 11.7 | Execution for ALLOW or approved requests | Same-call ALLOW, or AUTHORIZED through commit point or reservation | AP-U1 |
| 11.9, 11.10 | All fields always | "Except as limited by criterion 12" | AR-B10 |
| 12.1 | Create the task | Also set AWAITING_APPROVAL in the same transaction | AR-B1 |
| 12.3 | Show Material Parameters | Redacted; refund amount, currency, and target ID shown | AP-U6 |
| 12.4 | Routed role holder, not the Requester | Also task PENDING, request not blocked, current role holder | AR-B5, AR-C4 |
| 12.5 | Reject non-routed submitters | APPROVER_NOT_ELIGIBLE | AP-U2 |
| 12.9 | Task EXPIRED | Request EXPIRED as well | AR-B1 |
| 12.16 | Invalidate | Also close the request DENIED | AR-B1 |
| 13.1 | Recheck listed conditions and hard denials only | Full re-evaluation; proceed only on ALLOW or REQUIRE_APPROVAL with a valid Approval | AR-B4 |
| 13.2 | "Still holds" the role | "Currently holds" the role | AR-C4 |
| 13.4 | DENY with the failed check's code | Re-evaluation Record with all Findings; close under 31.10 with the Primary Reason Code | AR-C1 |
| 13.10 | Approval Task creation failure | Approver no longer holds the role → APPROVAL_INVALIDATED (old content moved to 12.23) | AR-N10, AR-C4 |
| 13.11 | Outcome event, EXECUTED or FAILED | Local commit sets EXECUTED with its evidence | AR-B3 |
| 13.14 | "Committed before committed to start" | One serialization order | AP-E8 |
| 14.1 | Execute each request at most once | At most one committed local effect per request ID | AP proposal A |
| 14.2 | Consume in the operation that commits Execution | Consume inside the commit point or reservation | AR-B3 |
| 14.3, 14.4 | DENY | DENY, attempt rejected, target request unchanged | AR-C1 |
| 14.5 | "Already executing or executed" → ACTION_ALREADY_EXECUTED | Confirmed committed success only | AR-C3 |
| 14.6 | Losers get ACTION_ALREADY_EXECUTED | ACTION_IN_PROGRESS, response only | AR-C3 |
| 14.7 | Reject later decisions | With APPROVAL_TASK_NOT_PENDING | AP-U2 |
| 15.1 | Audit event list | Adds Re-evaluation Records, reservations, hosted results, release or withhold, Quiescence checks; authoritative ledger | AP-U8 |
| 15.3 | Actor from Trusted Context | Or the configured Operator identity | AR-C7 |
| 16.4, 16.5 | Write before Execution starts; AUDIT_WRITE_FAILED | Insert inside the commit-point transaction; rollback; response-only code | AP proposal A |
| 16.7 | Alert when the outcome event fails | Hosted result unwritable → stays DISPATCHED, treated as unknown | AR-B9 |
| 18.3, 18.4 | Trigger on the returned code | Trigger on recorded Findings | AP-MON |
| 18.6 | Started tool executions | Recorded attempts that began a commit point or reservation | AR-B3 |
| 18.7 | Synthetic cost | Counts every committed reservation, including unknown outcomes | AP-HOST |
| 18.8 | "WHEN an Agent produces a drafted response" | Only from recorded successful hosted operations | AR-C13 |
| 19.2 | Bundle contents | Adds initial Decision, Re-evaluation Records, Findings, reservation and hosted results | AR-B11, AP-MON |
| 23.5 | ALLOW | ALLOW with records in the same call | AP-U1 |
| 23.6 | Record drafting | Drafting is a Hosted Model Operation | AR-C13 |
| 23.7 | HR request DENY | HR request with no PROHIBITED field; Primary Reason Code | AP-MON |
| 23.9 | "Return ALLOW and execute" | Commit point passes; EXECUTED; ALLOW Re-evaluation Record linked to the initial Decision | AR-B11 |
| 23.15 | Repeated requests until threshold | Third DENY within 10 minutes → MON-REPEATED-DENIAL | AR-C11 |
| 23.18 | Two separate accounts | Pre-provisioned synthetic accounts | AR-C9 |
| 24.4 | No messages to any external system | No customer communication; external data only through hosted operations | AR-C8 |
| 25.4 | Limitations list | Adds atomicity scope, hosted-call limits, unrecorded rejections, per-account separation of duties | AP-U8, AP-HOST, AR-N5 |
| 27.13, 27.14 | Invalidate approvals | Also close requests DENIED, in the suspension transaction | AR-B7 |
| 27.16 | "Committed to start before" | Ordered before under 13.14 | AP-E8 |
| 28.4 | Passes Revalidation | Passes its Execution Commit Point, as a Local Governed Write | AR-B3 |
| 29.9 to 29.13 | Enter, reject list, drain, export | Audit-gated entry, wider reject list, Quiescence, export after Quiescence, unknown outcomes marked | AR-C6, AP-U4 |
| 29.16, 29.17 | Outcome confirmation | Quiescence; OUTCOME_UNKNOWN is not proof that the provider stopped | AP-U4 |
| 29.19 to 29.21 | Operator inspection, exit, no automatic restart | Configured Operator identity; no automatic output release | AR-C7, AP-U5 |
| 12.8 | REJECT → DENIED | Only an accepted REJECT; also sets the task REJECTED | AR-B5 |
| 18.2 | Third DENY Decision | Counts DENY Decisions and DENY Re-evaluation Records | AP-MON |
| 32.2 | Revalidate and consume in the reservation | Also inserts the intent record and sets DISPATCHED before sending | AP-HOST |
| 30.9 | Reviewer or Administrator | Adds the assigned Security Owner within scope | AR-C5 |
| 30.12 to 30.14 | Unblock or close | Return to previous status; DENIED or INVALIDATED with explicit codes; expiry moved to 30.16 | AR-C5 |

New criteria: 6.8; 9.12; 10.12; 11.14, 11.15; 12.19 to 12.24; 13.15; 31.19 (initial DENY and INCOMPLETE states); 14.8, 14.9; 15.11 to 15.13; 16.11, 16.12; 18.27, 18.28; 19.7; 23.20 (the number previously held the moved AC-12 walkthrough); 24.10; 27.17 to 27.20; 29.22 to 29.25; 30.16, 30.17.

New requirements: 31 (Execution Commit Point and Action Request Lifecycle), 32 (Hosted Model Operations), 33 (Reason-Code Precedence and Findings).

New reason codes: ACTION_IN_PROGRESS, APPROVER_NOT_ELIGIBLE, APPROVAL_TASK_NOT_PENDING, APPROVAL_PARAMETERS_NOT_VISIBLE.

### 12.7 Idempotent-intake correction (AP-IDEM)

| Criterion | Previous wording (short) | Now |
|---|---|---|
| Glossary: Correlation ID | Links all Audit Events for one request | Trace identifier only; not unique; never used for deduplication |
| Glossary: Reason Code, Response-Only Result | (n/a) | Add IDEMPOTENCY_KEY_CONFLICT and ENVIRONMENT_GENERATION_MISMATCH |
| 9.11 | Validate issuer, expiry, requester, integration binding | Also check issuance in the current Environment Generation |
| 10.2 | Required request fields | Add Idempotency Key and Environment Generation identifier |
| 31.4 | Same-call rollback persists nothing; new request required | Persists neither request nor mapping; a resubmission with the same key counts as a first submission |
| 31.16 | Status query by request ID | Also by scoped Idempotency Key (34.14) |
| 31.17 | Query status after timeout; resubmit only if no success | Query by request ID or key; resubmit only with the same key and identical parameters |
| 33.1 | Intake precedence | Adds ENVIRONMENT_GENERATION_MISMATCH, IDEMPOTENCY_KEY_CONFLICT, and matching-retry resolution before evaluation |
| 33.3 | Attempt precedence | Adds ENVIRONMENT_GENERATION_MISMATCH |

New criteria: 29.26; Requirement 34 (criteria 1 to 21). New proposed tests: TC-015 to TC-023 (section 9.5).

### 12.8 Design-review clarification (DES-D1)

| Item | Previous wording (short) | Now | Reason |
|---|---|---|---|
| Glossary: Material Parameters | "… environment, Trusted Context, and action-specific values …" | Immutable business parameters plus the stable, resolved authorization context (authenticated integration and Requester account). Raw credentials, tokens, Requester Session References, client timestamps, Correlation IDs, the Idempotency Key, and retry-variant transport metadata are excluded from the Request Digest, but are still authenticated and validated on every submission. | Design found that including session references or timestamps in the digest would make a retry after a session refresh conflict, contradicting Requirement 34.2 and TC-019. No acceptance criterion changed. |

### 12.9 Design-review decisions on retry content (DES-M1, DES-M2)

| Item | Previous wording (short) | Now | Decision |
|---|---|---|---|
| Glossary | (n/a) | Adds "Operation Receipt" (minimal redacted record: request ID, outcome reference, operation type, completion timestamp, completion status, optional authorized synthetic target ID) and "Output Release Request" | DES-M1, DES-M2 |
| 14.5 | ACTION_ALREADY_EXECUTED with outcome reference | Adds the Operation Receipt for writes, subject to 34.22 | DES-M1 |
| 34.7 | Recorded status and outcome reference | Adds the redacted Operation Receipt recorded at commit, subject to 34.22 | DES-M1 |
| 34.22 (new) | (n/a) | If no longer authorized, return only permitted status metadata; no receipt; never repeat the effect | DES-M1 |
| 32.11 | Release in the original call or on explicit retrieval | Through an Output Release Request within scope; repeated release allowed under 32.13; never automatic | DES-M2 |
| 32.13 to 32.18 (new) | (n/a) | Repeatable stored-output release with a fresh recheck; never invokes the provider; no output for DISPATCHED, unknown, failed or withheld requests; durable evidence before returning output; no client-receipt claim; `Cache-Control: no-store` | DES-M2 |
| 34.12 | DISPATCHED, RESULT_RECORDED, OUTCOME_UNKNOWN | Hosted intake retries return status only for DISPATCHED, RESULT_RECORDED, EXECUTED, or OUTCOME_UNKNOWN; output only through an Output Release Request | DES-M2 |
| 25.4 | Limitations list | Adds: delivered output, receipts or data can't be recalled; a recorded release doesn't prove client receipt | DES-M2 |

Ordinary completed dataset reads remain status-only on retry (14.8 and 34.8 are unchanged). No retrieval counter exists. Retrieval never reruns inference. New design tests H-03 to H-10 are listed in `design.md` section 10.2.

### 12.10 Release recheck outcomes (DES-B1)

| Item | Previous wording (short) | Now | Decision |
|---|---|---|---|
| 32.10 | A failed recheck sets OUTPUT_WITHHELD | Only a *confirmed Hard Authorization Denial* sets OUTPUT_WITHHELD; the recheck is the complete release recheck on every attempt | DES-B1 |
| 33.4 | Withhold the output when applicability cannot be determined (range through POLICY_APPLICABILITY_UNKNOWN) | Range AGENT_NOT_ACTIVE through TOOL_ACCESS_NOT_APPROVED confirms a denial. If none is confirmed but applicability is undetermined: withhold that attempt only, return POLICY_APPLICABILITY_UNKNOWN, leave the status unchanged, and record and route the finding when the audit store is writable. Applies to 32.10 and 32.13. | DES-B1 |
| 32.19 (new) | (n/a) | Infrastructure, Policy Engine and release-evidence failures roll back, return a Response-Only Result with no output, leave status and stored output unchanged, and never set OUTPUT_WITHHELD | DES-B1 |

No new request state was added. Design section 3.7 and design tests H-11 to H-14 reflect the decision. Planning blocker B1 is closed.

## 13. Design handoff preferences (proposed design, not mandatory architecture)

These preferences come from the final review (FIN-5). They are inputs for `design.md`, not requirements. `design.md` may choose differently if it states why and still meets the binding guarantees below.

**Binding guarantees that any design must preserve (from the requirements):**

- No stale execution: one serialization order between governance mutations and Execution Commit Points or Dispatch Reservations, established by explicit concurrency controls, not by the existence of a transaction alone (Requirements 13.14 and 13.15).
- At most one committed local effect per request ID, single-use approvals, `ACTION_IN_PROGRESS` for concurrent ownership, and `ACTION_ALREADY_EXECUTED` only for confirmed success (Requirements 14 and 31).
- The pre-execution audit record is inserted inside the Execution Commit Point transaction before the local effect (Requirement 16.4).
- Hosted calls: at most one application-initiated dispatch attempt per request, no automatic redispatch, no hidden SDK or transport retries, and a recheck before output release (Requirement 32).
- Fail closed when applicability can't be determined (Requirements 13.12 and 30.8).
- Evidence exports are redacted JSON (Requirements 19.1, 19.4 and 29.13).

**Proposed preferences:**

1. **Synchronous checks with transactional coordination.** For the MVP, prefer running revalidation synchronously inside the Execution Commit Point transaction, which consumes the approval, inserts the pre-execution audit record, applies the local effect, and records `EXECUTED`. Prefer running policy-applicability evaluation and suspension-driven invalidation synchronously in the transaction that saves the rule or suspension, so no window exists in which a stale approval looks valid. A queued or asynchronous approach is not preferred for the MVP. If chosen, it must block affected executions until processing finishes.
2. **Versioned, redacted JSON evidence export.** Prefer one JSON document per Evidence Bundle, with a top-level `schema_version` (for example `"evidence-bundle/1"`), the label "synthetic internal governance evidence record", and redaction applied before serialization. The Pre-Reset Evidence Export can be a JSON array or JSON Lines file of such bundles plus redacted audit events, with its own `schema_version`. The exact schema is a design decision.
3. **No automatic upload and no public storage.** Exports are never uploaded automatically to any external service. They are never written to public, static, or web-served directories, including the web app's public or asset folders and anything served by the demo host. They are written only to an operator-specified local path outside the repository.
4. **Concurrency controls must be shown, not assumed (Requirement 13.15).** `design.md` must name the mechanism, such as a per-request row lock or serializable isolation with retry, used by both governance mutations and the commit point. It must explain how a suspension or policy change that races an execution ends up strictly before or after it. A suspension that affects many requests may lock each affected request, or take a broader lock that the commit point also takes.
5. **Provider client configuration (Requirement 32.5).** Turn off automatic retries in the provider SDK and HTTP client. Use one request timeout equal to the configured model timeout. Enable a retry only if the provider documents an idempotency key contract and the System uses it.
6. **Keyed request digest (AR-N2).** Prefer an HMAC-style keyed digest for the Request Digest, and never export the key. Evidence exports should state that the digest cannot be recomputed from the redacted content.
7. **Deterministic explanation templates (Requirement 11.14).** Keep one template per Primary Reason Code. AI-generated text, if any, is a separate labeled field.
8. **Seeded configuration (AR-N6).** Thresholds, phrase lists, policy rules, demo accounts, and fixtures can be seeded from versioned configuration and applied by an audited Administrator action. Full administration editors aren't required.
9. **Separation of duties is per authenticated account (AR-N5).** One person holding two accounts can't be detected without SSO, which is out of scope. The limitations view says so (Requirement 25.4).
10. **Bundled criteria (AR-N8).** Criteria were split only where needed for clear testing. 13.1, 22.1, and 29.10 remain bundled lists and can be tested as one table-driven case each.
11. **Idempotency enforcement (Requirement 34).**
    - Use a database unique constraint on the scoped key, inserted in the same transaction as the request and any same-call effect. A pre-insert status check alone does not satisfy Requirement 34.4.
    - Store the current Environment Generation in server state that is recreated on reset, and bind Requester Session References to it.
    - The demo agent should generate keys as random UUIDs or ULIDs, store each key with its pending intent until the outcome is known, and never derive keys from Correlation IDs.

## 14. Derived state transition tables (reference, not design)

These tables are derived from the requirements so that reviewers and test authors can check them. The "Criteria" column cites the authoritative requirement criteria; where a table and a criterion differ, the criterion wins.

### 14.1 Action Request transitions

| # | From | Trigger and guard | To | Primary code | Criteria |
|---|---|---|---|---|---|
| T1 | (none) | Credential, schema, or identity failure; maintenance; storage unavailable | No request persisted | Response-Only Result or CALLER_IDENTITY_MISMATCH | 9.4, 9.5, 10.3, 10.12, 29.10 |
| T1a | (none) | Old Environment Generation | No request persisted | ENVIRONMENT_GENERATION_MISMATCH | 34.19 |
| T1b | (none) | Scoped key already mapped, but the digest differs | No new request; original unchanged | IDEMPOTENCY_KEY_CONFLICT | 34.5 |
| T1c | (none) | Scoped key already mapped with the same digest | No new request; resolves to the original, whose status is unchanged | Original's status, per 34.7 to 34.12 | 34.6 |
| T1d | (none) | Mapping existence can't be determined | No request persisted | Response-Only Result | 34.13 |
| T2 | (none) | Context or Requester Session Reference missing or invalid; evaluation failed | INCOMPLETE | GOVERNANCE_CONTEXT_INCOMPLETE, POLICY_EVALUATION_FAILED | 10.4, 10.11, 11.8, 31.19 |
| T3 | (none) | A deny rule matches | DENIED | First match in 33.1 | 11.3, 11.4, 33.1, 31.19 |
| T4 | (none) | High-Impact Action | AWAITING_APPROVAL (task PENDING) | HUMAN_APPROVAL_REQUIRED | 12.1 |
| T4a | (none) | Task creation fails | No request persisted | Response-Only Result | 12.23 |
| T5 | (none) | ALLOW, local read or write, same call | EXECUTED | (none) | 31.3, 13.11 |
| T5a | (none) | Same-call transient or storage rollback | No request persisted | Response-Only Result | 31.4 |
| T5b | (none) | Same-call deterministic failure | FAILED | (outcome detail) | 31.5 |
| T6 | (none) | ALLOW, hosted, same call | DISPATCHED | (none) | 32.1 |
| T7 | AWAITING_APPROVAL | Accepted APPROVE | AUTHORIZED | (none) | 12.4, 12.24 |
| T8 | AWAITING_APPROVAL | Accepted REJECT | DENIED | APPROVAL_NOT_GRANTED | 12.8 |
| T9 | AWAITING_APPROVAL or BLOCKED | Task period passes (server time) | EXPIRED | APPROVAL_EXPIRED | 12.9, 30.16, 31.13 |
| T10 | AWAITING_APPROVAL, AUTHORIZED or BLOCKED | Suspension, or Agent or Use Case leaves ACTIVE | DENIED | AGENT_NOT_ACTIVE, ACTION_CATEGORY_SUSPENDED, USE_CASE_NOT_ACTIVE | 27.13, 27.14, 27.17, 27.19 |
| T11 | AWAITING_APPROVAL or AUTHORIZED | Applicable Policy Change | DENIED | APPROVAL_POLICY_CHANGED | 12.16 |
| T12 | AWAITING_APPROVAL or AUTHORIZED | Required owner role reassigned | DENIED | APPROVAL_INVALIDATED | 12.22 |
| T13 | AWAITING_APPROVAL or AUTHORIZED | Applicability can't be determined | BLOCKED_PENDING_REVIEW | POLICY_APPLICABILITY_UNKNOWN | 30.8, 13.12 |
| T14 | BLOCKED | Complete clean re-evaluation; task or approval still valid | Previous status | (none) | 30.12 |
| T15 | BLOCKED | Re-evaluation finds an applicable change | DENIED | APPROVAL_POLICY_CHANGED | 30.13 |
| T16 | BLOCKED | Re-evaluation incomplete or undetermined | BLOCKED_PENDING_REVIEW | POLICY_APPLICABILITY_UNKNOWN | 30.15 |
| T17 | BLOCKED | Authorized user invalidates | DENIED | APPROVAL_INVALIDATED | 30.9, 30.17 |
| T17a | BLOCKED | Already invalidated when re-evaluation completes | DENIED | APPROVAL_INVALIDATED | 30.14 |
| T18 | AUTHORIZED or BLOCKED | Approval validity passes | EXPIRED | APPROVAL_EXPIRED | 30.16, 31.13 |
| T19 | AUTHORIZED | Local commit point commits | EXECUTED | (none) | 31.6, 13.11, 14.2 |
| T19a | AUTHORIZED | Hosted reservation commits | DISPATCHED | (none) | 32.2 |
| T20 | AUTHORIZED | Revalidation fails (rollback) | DENIED, or EXPIRED for approval expiry | First match in 33.3 | 13.4, 31.10 |
| T21 | AUTHORIZED | Deterministic operation failure (rollback) | FAILED | (outcome detail) | 31.11 |
| T22 | AUTHORIZED | Confirmed transient rollback, or the closing record of T20 or T21 can't be written | AUTHORIZED | Response-Only Result | 31.9, 31.12, 16.5 |
| T22a | AUTHORIZED | Commit outcome unconfirmed | Whatever committed status is read; no further attempt until it is confirmed | (none) | 31.8 |
| T23 | AUTHORIZED | Another attempt holds the boundary | Unchanged | ACTION_IN_PROGRESS | 14.6 |
| T24 | EXECUTED | Repeat attempt | Unchanged | ACTION_ALREADY_EXECUTED; status only for reads | 14.5, 14.8, 14.9 |
| T25 | Other terminal state | Any attempt | Unchanged | Recorded terminal code | 31.2, 33.3 |
| T26 | DISPATCHED | Provider success recorded | RESULT_RECORDED | (none) | 32.6 |
| T27 | DISPATCHED | Provider-reported error | FAILED | (outcome detail) | 32.6 |
| T28 | DISPATCHED | Model timeout passes | OUTCOME_UNKNOWN (or DISPATCHED treated as unknown if unwritable) | (none) | 32.7, 32.8, 16.7 |
| T29 | RESULT_RECORDED | Release recheck passes | EXECUTED | (none) | 32.10, 33.4 |
| T30 | RESULT_RECORDED | Release recheck confirms a Hard Authorization Denial | OUTPUT_WITHHELD | First match in 33.4 | 32.10, 33.4 |
| T30c | RESULT_RECORDED or EXECUTED (hosted) | Release recheck: applicability undetermined, no denial confirmed | Unchanged; output withheld for this attempt; finding recorded and routed | POLICY_APPLICABILITY_UNKNOWN | 33.4 |
| T30d | RESULT_RECORDED or EXECUTED (hosted) | Infrastructure, Policy Engine or release-evidence failure | Unchanged; rollback; no output | (Response-Only Result) | 32.16, 32.19 |
| T30a | EXECUTED (hosted) | Output Release Request; fresh recheck passes | EXECUTED (same stored output returned) | (none) | 32.13, 32.14 |
| T30b | EXECUTED (hosted) | Output Release Request; fresh recheck confirms a denial, or maintenance | EXECUTED (output withheld for this attempt) | First match in 33.4, or ENVIRONMENT_RESET_IN_PROGRESS | 32.13, 29.10 |
| T31 | OUTCOME_UNKNOWN | Late result | OUTCOME_UNKNOWN, never released | (none) | 32.9, 32.15 |
| T32 | DISPATCHED or RESULT_RECORDED | Suspension or leaving ACTIVE | Unchanged; output withheld at recheck | (none) | 27.18 |

Linked changes: entering any terminal state other than EXECUTED invalidates any unconsumed Approval or PENDING task (31.14). Expiry is time-derived (31.13). During maintenance only the operations in 29.22 run (T9, T18, T26 to T28).

### 14.2 Approval Task transitions

| From | Trigger | To | Criteria |
|---|---|---|---|
| PENDING | Accepted APPROVE | APPROVED | 12.4, 12.24 |
| PENDING | Accepted REJECT | REJECTED | 12.4, 12.8 |
| PENDING | Period passes | EXPIRED | 12.9, 31.13 |
| PENDING | Policy change, owner change, suspension, lifecycle exit, re-evaluation, reviewer invalidation, request terminal | INVALIDATED | 12.16, 12.22, 27.13, 27.14, 30.13, 30.17, 31.14 |
| Not PENDING | Any decision | Unchanged; rejected | 12.20, 14.7 |

### 14.3 Approval transitions

| From | Trigger | To | Criteria |
|---|---|---|---|
| APPROVED | Commit point or reservation commits | CONSUMED | 14.2, 31.6, 32.2 |
| APPROVED | Validity passes | EXPIRED | 31.13, 31.10 |
| APPROVED | Policy change, owner change, suspension, lifecycle exit, re-evaluation, reviewer invalidation, failed revalidation, deterministic failure, request terminal | INVALIDATED | 12.16, 12.22, 27.13, 27.14, 30.13, 30.17, 31.10, 31.11, 31.14 |
| Terminal | Resume, maintenance exit, or any other trigger | Unchanged | 27.12, 29.21, 30.14 |

## R16.2 recording of rejected audit-modification attempts (S1 closeout)

**Requirement text (R16.2):** "IF any user, including an Administrator, attempts to modify or delete an Audit Event through the System, THEN THE System SHALL reject the attempt and record it as a new Audit Event." R16.1 defines "through the System" as any user interface, API or MCP tool. Design §7.1 says the same. R16.9 states that the controls stop application-level changes only, and that a privileged database or host operator can still alter rows.

**Actor scope:** any user, including an Administrator, acting through the System.

**Implemented and verified (application-observed attempts).** `apps/server/src/audit/rejection.ts`, wired into the governed transaction runner (`db/tx.ts`):
- The statement is rejected by the database (the application role has no UPDATE or DELETE privilege, and a trigger rejects it for any role).
- The whole transaction rolls back.
- After the rollback, a sanitized `AUDIT_MODIFICATION_REJECTED` event is appended in a fresh transaction, through the same `insertAudit` control and identity sequence as every other event. It uses the application role that already failed, not the operator or owner role. No privilege was added. The original error is rethrown unchanged.
- The event holds only: operation (UPDATE, DELETE or TRUNCATE), SQLSTATE, how it was rejected, and the transaction kind. No SQL text, values, row content or identifiers.
- If the rejection event cannot be written, the modification stays rejected, one sanitized operational log entry says the event was NOT recorded, and nothing is claimed as durable. The failure path writes nothing to the database, so it cannot recurse. A throwing logger changes nothing.
- PostgreSQL's permission error (42501) does not say which statement caused it, so the pool tags each failed query with its statement type (type only, never parameters). A failed INSERT into `audit_events` (an audit-write failure, R16.5) is therefore never reported as tampering.
- Tests: `R16.2.audit-rejection.test.ts` (15 tests): original row unchanged, probe row in the same transaction rolled back, event survives, event sanitized, no privilege widened, logger failure cannot permit the change, classification is strict. Mutation check: with the recording call disabled, 8 of them fail.

**Scope decision (S1 closeout, option (a)).** R16.2 covers audit-modification attempts through the application. Direct SQL attempts outside the application are outside this application-level recording guarantee. The database still rejects them (the application role gets SQLSTATE 42501, and any role hits the append-only trigger, PGG01), and the PostgreSQL server log carries the error. **A direct-SQL rejection is not itself recorded as an application Audit Event.** Nothing was added for it: no `dblink`, no log collector, no database privilege and no API. A privileged database operator can still alter rows (R16.9).

**A-04, as amended** (tasks.md task 2.2), has two parts, each with executable coverage in `A-04.audit-controls.test.ts`:
- (i) Direct UPDATE, DELETE and TRUNCATE with the app role are rejected by PostgreSQL, and the rejection leaves no row in the audit table.
- (ii) An attempt observed by the application's database layer is rejected, the transaction is rolled back, and a sanitized event is recorded in a fresh transaction. `R16.2.audit-rejection.test.ts` covers the details.

The earlier `it.todo` was replaced by an executable test of the approved scope, not deleted. **No todo remains.**

**Actor attribution.** An internal attempt has no authenticated human actor, so the event is attributed to `application` (type SYSTEM). No user identity is guessed or filled in. S1 has no user-reachable operation that could modify an Audit Event (R16.1). Any future path that lets a user originate such an attempt must pass that user's trusted, authenticated identity (never one taken from request input) to the recording layer (`recordAuditModificationRejected`), and the event must then name that actor.

**Other limits of the application-level recording:**
- Statements outside governed transactions (session rows, requester references, the pre-transaction audit inserts) are not observed. They issue fixed statements and none touches existing audit rows.
- The recording uses the application role that already failed. If that role cannot insert audit events, the rejection event cannot be written; the change stays rejected and one sanitized operational log entry says so.

## Accepted environment variable names (S1 closeout)

The implemented `PGG_*` names are accepted: `PGG_OWNER_PASSWORD`, `PGG_APP_PASSWORD`, `PGG_OPERATOR_DB_PASSWORD`, `PGG_DB_HOST`, `PGG_DB_PORT`, `PGG_DB_NAME`, `PGG_OPERATOR_ID`. Connection URLs are built from them and never stored. `DATABASE_URL` remains an optional override of the application connection only. There is no `OPERATOR_DATABASE_URL`.

## Documentation consistency amendment: environment configuration in design.md (S1 closeout)

This is a documentation-only amendment. It changes no requirement, behavior or test. `design.md` §2.4 (Secrets) and §8.2 (Operator CLI) named `DATABASE_URL` and `OPERATOR_DATABASE_URL`. The implementation has separate fields and one credential per database role, so there is no one-to-one replacement. They now read:
- §2.4 lists `PGG_APP_PASSWORD` (server process), `PGG_OPERATOR_DB_PASSWORD` (operator CLI only) and `PGG_OWNER_PASSWORD` (migrations and database creation only) as three separate rows. The database location comes from `PGG_DB_HOST`, `PGG_DB_PORT` and `PGG_DB_NAME`. `DATABASE_URL` is noted as an optional override of the application connection only.
- §8.2 says the CLI requires `PGG_OPERATOR_DB_PASSWORD` (with the same location variables) and `PGG_OPERATOR_ID`.

## S2 pre-implementation amendments (approved at S2 start)

These are narrow clarifications recorded before any S2 code. They change no requirement text.
1. **Seed and reset.** The seed gains the minimum Permission for `refund_request_tool` (operation FINANCIAL, environment DEV, the approved purpose, version 1.0). `pgg_dev` is reset, migrated and seeded, only after checking that the target resolves to `127.0.0.1:55432/pgg_dev` and refusing otherwise (including an inherited `DATABASE_URL`).
2. **Intake reconciliation (R31.8).** T_intake now follows design §3.6 like T_commit. See task 11.2.
3. **Requester handle.** New internal-hop field and a dedicated secret, `REQUESTER_HANDLE_SECRET`. See task 12.1 and design §2.1 and §2.4.
4. **Interfaces.** `GET /api/v1/approval-tasks` and an optional `approval_id` on `/execute` (justified by R14.3, R14.4, P-01).
5. **Approval periods.** R12.9 and R12.10 say "configured". Defaults: a task expires 24 hours after creation, an approval is valid for 60 minutes after APPROVE. Both are checked against server time (R31.13).
6. **R33.2 order.** The requirement text puts REQUESTER_CANNOT_APPROVE before APPROVER_NOT_ELIGIBLE for a user without the role. `APPROVAL_DECISION_PRECEDENCE` in `@pgg/core` lists APPROVER_NOT_ELIGIBLE twice, and its first position would rank the role check above the requester check. S2 implements the order from the text and does not use `selectPrimary` for decisions.
7. **Agent principal on the decision endpoint.** A request that carries a valid integration key instead of a session is rejected with APPROVER_NOT_ELIGIBLE and audited (R12.5).
8. **Fault injection.** Test-only, under `apps/server/test/`. Production code may not import it (lint rule).

## S2 implementation notes (tasks 10 to 13)

**What was built.** Migration `0003` (approval tasks, approvals, execution attempts, operation receipts, with least-privilege grants and transition guards); T_decide and the approval queue; the commit point `/execute` with T_close; uncertain-commit reconciliation for both the commit point and intake; receipts on matching retries and execute retries after a fresh recheck; the agent's refund flow with requester-handle correlation; the per-request evidence export; the approval queue and receipt display in the web app.

**Decisions taken inside the approved amendments.**
- *Decision order.* T_decide follows the order in the text of R33.2, not the table in `@pgg/core`. A mutation test confirms the requester check really ranks above the role check.
- *Receipt retries are recorded, and fail closed for the receipt.* Each retry writes a Re-evaluation Record (`REEVAL_RELEASE`) and an Audit Event (`RECEIPT_RETURNED` or `RECEIPT_WITHHELD`) inside a savepoint. If that record cannot be written, the response still says ACTION_ALREADY_EXECUTED (the commit is real) but carries no receipt. This reads R14.5 ("record an Audit Event when the audit store is writable") together with R11.15 and R34.22; it is a judgment, flagged for review.
- *Which attempts leave a row.* A successful commit point writes `execution_attempts` COMMITTED. T_close writes ROLLED_BACK. A transient rollback writes nothing. The attempt id is therefore the proof of commit that reconciliation looks up.
- *`/execute` status codes.* Results that carry a request status (including a denial found by revalidation) are HTTP 200 with the status in the body. ACTION_IN_PROGRESS, APPROVAL_ALREADY_USED, APPROVAL_REQUEST_MISMATCH and generation mismatches are 409. Transient failures are 503, and an unresolved commit is 504 `outcome_unconfirmed`.
- *Approval validity.* 24 hours for a task, 60 minutes for an approval after APPROVE. Fixed defaults.
- *R12.15 (no eligible approver).* Computed when the queue is built (the only holder of the role is the requester) rather than stored as a column.
- *Comments.* The approver's free-text comment is not stored; only `has_comment` is. This keeps free text out of evidence and exports.

**A mistake worth recording.** While adding the dev-reset guard, a first version checked the database name from the environment instead of the name given on the command line. Running `reset-dev pgg_test` as a negative test therefore went through and reset `pgg_test`. It is disposable (`test:db` recreates it on every run), so nothing was lost, but it is exactly what the rule forbids. The guard now accepts only `pgg_dev` and runs every target check before any connection is opened (a second flaw was that a wrong port was contacted before the guard ran). Unit tests for the guard are in `dev-target.test.ts`.

**Test infrastructure.** `apps/server/test/db/faults.ts` wraps the Kysely driver to inject: a dropped response after a real COMMIT, a COMMIT that is delayed while the connection error is reported, a COMMIT that is never forwarded, and a statement failure. K-01 runs the real commit point in a child process and `SIGKILL`s it. Nothing under `src/` may import test code (a lint rule, with negative fixtures in `lint-selftest`).

**Verified, with the limits stated.** Deadlock and lock-timeout behavior is verified against real PostgreSQL contention. The serialization-failure case (R-02) uses an injected error, because read-committed transactions cannot produce one naturally. Causes of revalidation failure that S3 will create (suspension, owner change, permission revoke) are produced by direct state changes under the exclusive governance lock, not by S3 endpoints, because those endpoints do not exist yet.

**Known gaps found during S2.**
- Pending refunds are held in the agent's memory only. After an agent restart the user must ask again; the gateway is unaffected.
- The `outcome_unconfirmed` answer for an in-flight commit relies on the open transaction's row lock to stop a second attempt; this was shown for execute (ACTION_IN_PROGRESS) and for intake (the idempotency mapping wait).
- `design.md` §3.4 step 3 lists `approval_id` only as "a supplied approval ID"; the optional body field is the minimal reading and is documented in the interface table.

## S2 closeout (decisions 1 to 5)

**1. Receipt withheld when the recheck record cannot be written (approved).** The receipt is withheld. A status-only ACTION_ALREADY_EXECUTED is returned only because durable evidence confirms the execution and the caller was authenticated and is currently permitted that status metadata. The response carries no receipt, target, parameter or result. It is not presented as a denial and it records no denial: no `RECEIPT_WITHHELD` event or DENY Re-evaluation Record is written, because the check could not be recorded, which is different from a confirmed authorization denial. The completed operation is untouched: no second effect, no approval consumption, no execution evidence, no new attempt. Status lookups stay receipt-free. A later authorized retry, once the record can be written, returns the original receipt byte for byte. Coverage: `H-03.receipts.test.ts`, "receipt withheld because the required recheck record cannot be written", 4 tests (a full before/after state comparison, recovery, an authentication check, a simultaneous real authorization loss, and repeated failures). Mutating the code to release the receipt anyway fails three tests.

**2. Expiry defaults (approved) and what they conflict with.** 60 minutes for an approval and 24 hours for a task. (Superseded in part by the final closeout below: these are now the defaults of validated startup configuration, no longer fixed constants.) Start timestamps: a task starts at the server time of its creating transaction, an approval at the server time of its APPROVE transaction. Recorded in design 4.2 and 4.3 as an amendment. Flagged, not chosen silently:
- R12.9 and R12.10 say "configured". At first there was no configuration; the final closeout below added it.
- The design gave no default for either period. Its only 24-hour default is for risk-tier proposals (4.7). The two defaults are the reviewer's.
- R12.9 does not say when the task period starts. Task creation is the reading used.
- R31.13 says the sweeper persists EXPIRED. The sweeper is slice S3. Until then an expired task that nobody touches keeps its stored status PENDING (and its request AWAITING_APPROVAL). Every check treats it as expired at once, and the first decision, execute or queue read that touches it persists EXPIRED, but the Requests list and the timeline show the stored status. **This is a visible gap until S3.**
Server time is PostgreSQL's `now()`, the start time of the current transaction. For tests, a server-side clock seam (default absent) places time exactly before, at or after a boundary; it is not reachable from a request.

**3. Agent restart and operation identity.** "The user must ask again" was imprecise. What actually happens now, after the agent loses its memory (it deliberately has no database):
- The agent says it has no record of the refund and cannot recover it. It sends no request, executes nothing, and generates no key. Before this closeout, "retry refund..." silently created a new request with a new key, and "check my refund" said "no pending refund" although one existed. Both are fixed.
- Retry-like words ("retry", "again", "resubmit", "didn't go through") can never create a refund, whatever else the message says. "Check", "status" and similar never create one either.
- A genuinely new refund must say so ("New refund £12.50 for TCK-1042", "another", "separate"). It gets a new key and is labeled as a separate request.
- The agent never chooses among several remembered matches. It asks.
- Recovery after a restart is NOT possible with the approved interfaces, and the agent says so. The record of what happened is on the Requests page.
Executable coverage: `restart.test.ts` (23 agent tests, 15 fail if retry-like language is allowed to create a refund) and `restart.regression.test.ts` (3 gateway tests: a new request after memory loss cannot borrow the first approval, cannot run without its own, and leaves the completed refund and its receipt untouched).
**Residual gaps, needing a decision (not expanded here):**
(a) *Closed in the final closeout (see below).* A plain "Refund £12.50 for TCK-1042" after a restart looked identical to a first request and created a separate pending request, which could produce a duplicate approval task. A plain command now asks first and submits nothing.
(b) A refund that was approved but not yet executed when the agent restarted is stranded: only the agent calls `/execute`, so it cannot run until its approval expires after 60 minutes, and the user has to request again.
Options, each needing approval: deriving the key deterministically from the requester and parameters (a change to the approved UUIDv7 key scheme, with a "new" counter); or the server passing the requester's open requests to the agent on the internal hop (a new interface field); or a duplicate flag on the approval queue. None was done.

**4. Reset-guard defect, recorded as a fixed tooling safety defect.** *Affected database: `pgg_test` (disposable, recreated by every `test:db` run). `pgg_dev` was not affected by this incident; an earlier closeout report that said otherwise was wrong, and this section and the incident note above are the corrected record. Only the wording is corrected, no behavior changed.* `reset-dev` once took the database name from the environment instead of the command-line argument, so `reset-dev pgg_test` reset `pgg_test`, and it contacted a wrong port before checking it. It is fixed, and the logic now lives in `scripts/db-admin-lib.ts` with every side effect injected. `db-admin.reset-guard.test.ts` (60 tests, spies only, no real database) proves invalid names, ports, hosts, `DATABASE_URL`, and the libpq overrides `PGHOST`, `PGPORT`, `PGDATABASE`, `PGSERVICE` and `PGSERVICEFILE` are refused before any client is created, any connection is opened, any port is probed, or any query is issued. Later guards (a listening service, a server that is not the project-local cluster) are shown to refuse before DROP. Reintroducing each original flaw makes the tests fail. No further `pgg_dev` reset was run.

**5. Playwright timeouts, recorded exactly.** Commit `579b5e3` changed `playwright.config.ts`: the per-test timeout went from Playwright's default of 30000 ms (no setting existed; read from Playwright 1.65 source) to 60000 ms, and the `expect` timeout from the default of 5000 ms to 10000 ms. The web-server start timeout (120000 ms) is unchanged. **The cause of the failure that prompted this is not established.** The failing step was a chat turn still showing "Waiting for the agent…" after 5000 ms. The same test passed alone, passed together with the other S2 specs, and passed in four later full runs. One later full run was about twice as slow as another (57 s against 29 s) while the machine load average was 27 to 35, but the load during the failing run was not measured, so load is a correlation, not a demonstrated cause. Slower-than-5-second chat turns also have other possible contributors that were not ruled out, such as a bounded lock wait followed by the agent's retry pause. The timeouts were raised to stop a slow turn from failing a run, not because a cause was proven.

## S2 final closeout

**Git clarification (recorded at the user's request).** At the S2 closeout review the local `origin/main` reference showed a push at 2026-11-13 23:54:26 UTC (`7585d3f` to `57dfdc1`). The user confirmed that **they pushed those commits manually**. It was not an agent action, and no incident cleanup or remote investigation is needed. The standing rule is unchanged: the agent must not push or sync unless the user explicitly authorizes it, and the user's manual push grants no ongoing permission. The earlier statements that nothing was pushed were correct for agent actions but were made without checking the remote-tracking reflog. Remote GitHub Actions (V-02) stays NOT RUN/unverified until an actual workflow result is checked; a push alone does not verify it.

**1. Plain refund re-ask after lost correlation.** The agent holds pending operations in memory only and has no database. When a plain refund command ("Refund £12.50 for TCK-1042") matches nothing it remembers, it cannot know whether this is a first request or one whose memory it lost, and a request may already exist at the gateway. So it now:
- sends nothing, creates no pending entry and generates no key (outcome `NEEDS_INTENT`);
- asks whether this is a genuinely new refund or an attempt to continue an earlier one;
- never describes its missing memory as proof that no gateway request exists;
- creates an operation only for an explicit "New refund ..." ("another", "separate" and similar also count), with a new UUIDv7 key. UUIDv7 keys are unchanged. No deterministic key derivation, open-requests summary interface or duplicate-detection infrastructure was added;
- still resolves a plain repeat to the original operation while it remembers it, and still asks when several match.
A consequence worth knowing: because the agent cannot tell a first request from a post-restart one, even the very first refund of a session needs the words "New refund ...". The demo console's example button and the e2e specs use that wording.
**Recovery actions that exist, and those that do not.** Through the agent, "Check my refund" resumes an operation only while the agent still remembers it. There is no mechanism that resumes an operation the agent has forgotten. The Requests page is view-only (list, timeline, evidence export): it cannot run or resume a refund, and the agent's replies say so. **Remaining limitation:** a refund that was approved but not yet executed when the agent lost its memory cannot be executed through the agent in this MVP. Its approval lapses by itself when its period ends (60 minutes after APPROVE by default), and the user must make a deliberate new request. Closing this needs one of the three interface changes listed under item 3, which are not approved.
Executable coverage: `restart.test.ts` (31 agent tests including 8 for the plain re-ask: agent just started, after a restart that lost a real request, repeated asks, wording that does not claim no request exists and does not imply the Requests page resumes anything, explicit "New refund" then plain repeat, different amount or ticket, requester isolation, stale generation). Zero gateway calls (no submit, status or execute) are asserted before explicit intent. Making a plain command submit again fails 8 tests. `e2e/s2-refund.spec.ts` adds a browser test that counts `action_requests` rows for a ticket: unchanged after the plain command, one more after "New refund ...".

**2. Configured expiry periods (R12.9, R12.10).**
| Variable | Unit | Default | Starts at | Stored in |
|---|---|---|---|---|
| `PGG_APPROVAL_VALIDITY_MINUTES` | minutes | 60 | the APPROVE transaction's server time | `approvals.expires_at` |
| `PGG_APPROVAL_TASK_EXPIRY_HOURS` | hours | 24 | the creating transaction's server time | `approval_tasks.expires_at` |
Read once at startup into `AppConfig.approvalValidityMs` and `approvalTaskExpiryMs` (milliseconds). Unset or empty means the default. Otherwise the value must be a plain positive decimal number: no sign, exponent, hex, unit suffix or comma. It must be greater than 0 and at most 10 years. Anything else stops startup with a message naming the variable and unit. The 10-year bound is a choice of mine, to keep a typing error from overflowing a date or meaning "never"; it is not from the requirements. There is no configuration UI, no live update and no S3 configuration subsystem. Because `expires_at` is written when the row is created and the application role has no UPDATE privilege on it (a database guard also refuses any change), a restart with other values never rewrites an existing expiry; only later tasks and approvals use the new values. Coverage: `expiry.config.test.ts` (non-default 10-minute and 2-hour periods and 90-minute and 36-hour periods, exact boundaries one millisecond before and at expiry, and a restart with different values leaving stored deadlines binding), the validation cases in `env.config.test.ts`, and the earlier `expiry.test.ts` for the defaults. Ignoring the configuration in the code fails all 6 config tests.

**3. Incident wording.** See the corrected item 4 above: the wrong-target reset affected `pgg_test`, not `pgg_dev`. No executable behavior was changed for this.

**S2 acceptance (checkpoint 13).** The reviewer accepted S2 with its documented limitations and verification exceptions: explicit "New refund ..." intent when correlation memory is unavailable; no agent recovery for an approved but unexecuted refund whose memory is lost; configured expiry periods (60 minutes and 24 hours by default); the 10-year defensive cap; and V-01 and V-02 unverified.
**`operator.seed.test.ts` timeouts, recorded accurately.** The final retained DB log with a failure (`db-final-2.txt`) is 223 passed, 1 failed (a 30000 ms timeout in "stores no plaintext password or key in any table"). A rerun of that file alone timed out the same way. Both happened while the machine load average was 120 to 210. A later rerun of that file passed with the load average near 30, and the next full run (`db-final-3.txt`) passed 224 of 224. The final `ci:local` run (`ci-s2-final.txt`) also passed 224 of 224. Load is correlated, not established as the cause. Nothing was changed and no timeout was raised.


## S3: governance changes, races and invalidation

Authorized at the S3 preflight with decisions D1 to D8, recorded as design section 4.5.1 and the tasks.md S3 amendments before any code.

**What was built.** Migration `0004_governance` (suspensions, suspension requests, risk-tier proposals, `config_versions.document`, guards, minimum column-level grants for the application role); a pure Rule Applicability function and a strict governance-document schema in `packages/core`; `apps/server/src/governance/*` (closure, expiry, suspensions, owners, lifecycle, policy changes, config, risk proposals, blocked review, read models, sweeper); `routes/governance.ts`; the Governance view; and a display-only expiry label.

**D1 configuration apply.** The document is the governance part of the seed schema, strict, with no accounts, credentials, integrations, fixtures or system state. Every governance mutation (suspend, resume of an agent, owner change, Permission revoke, proposal approval, apply) records a new `config_versions` row holding the document after the change, so the expected base version covers every intervening change and a revoked Permission cannot be silently revived by an older document. The authoritative diff is computed after exclusive L1. Omitting an entity is refused except for policy rules. A downgrade of a CRITICAL tier is never applied: exactly one, alone, becomes a proposal; any mix is rejected whole with an actionable message. Stored documents are scanned for forbidden field names and checked against every secret value in tests.

**D2 applicability.** `packages/core/src/applicability.ts`, tests map each criterion R30.3 to R30.8. **Interpretation recorded for review:** a rule that governed an approval and whose scope is later narrowed away is APPLICABLE (R30.3 says the previous version is evaluated), which errs toward a fresh approval. Infrastructure failures are never turned into UNDETERMINED or into a denial (tested by making the database refuse the Decision write: the whole apply fails, nothing changes).

**D3 migration.** Up, down and up on a disposable database; least-privilege tests on the application role (listed update columns only; no privilege on accounts, integrations, system_state; every governance write refused without the exclusive lock). Existing configuration rows state their missing document as `PRE_S3_HASH_ONLY`; nothing was reconstructed. `pgg_dev` was migrated non-destructively after verifying the isolated target (127.0.0.1:55432, no override variables, nothing listening, no open sessions): its data was untouched.

**D4 blocked causes.** Structured `APPLICABILITY_BLOCK` findings in `REEVAL_APPLICABILITY` Decisions with immutable snapshots of the old and new record; a clearing Decision lists the cause IDs it cleared. A clean latest change never clears an older cause. A block with no recorded cause cannot be cleared. There is no release route (404), and the UI has no release control.

**D5 barriers.** Test-only driver wrapper (`apps/server/test/db/barrier.ts`) pausing a governed transaction while it holds its lock; **no hook, route, environment variable or global was added to `src`**. `npm run check:test-code` fails if production source imports test-only code or if a build output contains a test implementation, with a positive control and a planted-import demonstration. The new lint rule against starting a governance mutation inside an execution transaction is syntactic only and says so.

**D6 label.** `expiry` in the request list and timeline: kind, `expiresAt`, `reached` from server time. Shown as "Expiry time reached; recording pending" beside "Recorded status: ...". Never an input to authorization.

**D7 I-01.** Agent and category legs in `I-01.suspension.test.ts`, use-case leg in `I-01.usecase-leg.test.ts`, one obligation, both pass.

**D8 interfaces.** Read endpoints `state` and `config` plus the non-authoritative `config/diff`. A governance transaction whose L1 acquisition times out returns 503 `GOVERNANCE_LOCK_TIMEOUT` and rolled back whole; the phase is tracked in `withGovernanceTx`, so a row-lock (L2) timeout is reported as `GOVERNANCE_BUSY`, never as an L1 timeout (both tested).

**Sweeper.** Shared L1; due requests claimed `FOR UPDATE ... SKIP LOCKED` in ascending ID order with a batch limit; request rows then tasks then approvals, in ascending order; eligibility rechecked after locking and every write conditional; AWAITING_APPROVAL, AUTHORIZED and BLOCKED_PENDING_REVIEW only. A governance mutation holding L1 makes the sweep give up after the bounded 2 s wait (`skippedBusy`); an audit failure rolls the batch back whole. **A bug found by a test:** `opts.onSweep?.(await sweepOnce(...))` did not evaluate the sweep when no callback was given, which is exactly how the production bootstrap calls it, so the scheduled sweeper would never have run. Fixed; a test (the schedule continuing through audit failures with no `onSweep`) now covers it.

**Things found and changed in existing S2 tests (stated openly).** Two S2 timing tests failed in full runs while the machine load average rose above 20: `tx.helpers` "two execution transactions run concurrently" (an 80 ms head start against a 300 ms sleep) and `K-02` "intake: COMMIT still in flight" (a 4 s delayed COMMIT against wall-clock steps). Both passed alone and in two earlier full runs. The first was made deterministic (A stays open until B has run inside its own transaction; same assertion) and the second's delay was lengthened to 8 s with a longer wait. **Load is correlated with both failures and is not established as the cause.** `operator.seed.test.ts` already needed the earlier connection-reuse change. Test files that create accounts now remove them (the seeded account count is asserted elsewhere).

**S-01 rewritten as agreed.** It now asserts the real revoke endpoint's terminal outcome (DENIED, APPROVAL_POLICY_CHANGED, approval INVALIDATED with a recorded Decision) instead of an execute-time denial. The helper-based S2 tests remain as defence in depth: they prove that execute's own full revalidation denies a change that reaches the database by any other route.

**Remaining limitations.** See the README "S3 limits" and the checkpoint 16 entry in tasks.md.

## S3 review round 1

**Git.** The local `origin/main` reflog has four entries, all "update by push": `7585d3f` (2026-11-13 18:37:33 UTC), `57dfdc1` (23:54:26), `7fdfd0a` (2026-11-14 09:54:19) and `9aa9542` (10:11:07). The last two were created locally at 09:48:42 and 10:04:50, so each push came about 5 to 6 minutes after the commit it moved to. There is no `FETCH_HEAD` (no fetch ran), the local `main` reflog records only commits, there are no hooks, and the remote URL carries no credentials. "Update by push" says the remote-tracking reference was updated by a push from this clone. **It does not say who or what ran it, and the Git identity is not evidence of that.** No network check, fetch, push or history change was made. **Clarification from the user: the intervening pushes (`7fdfd0a` and `9aa9542`) were their manual actions.** That ends the investigation. The standing rule is unchanged: the agent must not push or sync without explicit approval, and the user's manual pushes grant no ongoing permission.

**Omission and retirement, as implemented.** (1) Omitting an entry that something else still refers to fails the strict schema: `CONFIG_INVALID`, naming the dangling reference. (2) Omitting an entry nothing refers to fails the plan: `REMOVAL_NOT_SUPPORTED` with "Retire it (set its status to RETIRED)" or, for a Permission, "set its status to REVOKED". Both apply to vendors, models, use cases, agents, datasets, tools and Permissions, with or without audit events (design 9.1 only required refusal for entries with audit events, so this is stricter). (3) Only policy rules may be omitted. Explicit retirement paths: vendors, models, datasets, tools: `status: RETIRED`; agents: RETIRED through the lifecycle helper (closes open requests with AGENT_NOT_ACTIVE, reason LIFECYCLE); use cases: RETIRED (USE_CASE_NOT_ACTIVE); Permissions: REVOKED, permanent. Nothing is deleted except a policy rule.

**Policy-rule removal evidence.** Decisions and Approvals hold `{ruleId, revision}` in JSON with no foreign key, so removal cannot cascade; a test compares the IDs of every Decision and Approval that named the rule before and after. The removal event now stores the rule's full previous record (it did not before: a rule removed by the first apply on an environment migrated from S2 would otherwise have survived only in the Decisions that name it). Earlier configuration versions keep the document that contained it, except the pre-S3 hash-only version. **Gap, not fixed:** a removed rule's ID can be added again with revision 1, which would make an old `(ruleId, revision)` reference ambiguous. Options: refuse reuse of a removed ID, or continue revision numbering. Needs your decision.

**Suspended, then retired.** For an agent, enforcement is the agent's own status (evaluate reads `agents.status`); the suspension row records who suspended it, why and when, and is the handle Resume uses. For an Action Category the open row is the marker (`categorySuspended`). Retiring a suspended agent keeps the row (never resumed, never deleted: the application role has no DELETE). The read model now says `open: false, superseded: true`; Resume returns 409 `NOT_SUSPENDED`; no route returns a retired agent to ACTIVE (configuration refuses it too); closed requests, tasks and approvals stay closed; the view shows "Retired. This is final." and no resume or suspend control. No reactivation workflow was invented.

**Traceability of the stated limits.**
- *Risk tier has no evaluator effect.* Not required: R7.4 and R7.5 define a High-Impact Action by the Tool's risk level and operation type or by Policy, not by the use-case tier, and the glossary defines the tier as an internal classification. **But** R7.2 and R7.3 require showing the classification guidelines and the tier's consequences, including which actions need approval, when a tier is selected and before the use case is saved; task 14.5 lists "7.1 to 7.3". That display is required and **not implemented** (the configuration editor is plain JSON). R7.8 (label as an internal classification in every view and export) is implemented only in the proposals section.
- *Blocked requests: no notification outside Governance.* Not required: R30.8 says the request is routed "to the Use Case's Security Owner and to Administrators for review", R30.9 names who may act, and no requirement or design text mentions any notification channel. "Route" was implemented the way R12.2 routes an Approval Task: an assignment-filtered work list (Security Owner of that use case, Administrators, and Reviewers because R30.9 lets them act). The dashboard (R20.1) is slice S5.
- *Configuration document exclusions.* Accounts: not required, R24.10 allows only pre-provisioned accounts and no self-registration. Fixtures and system state: not governance records. **Integrations: implemented separately in closeout round 2** (see "R2.3 integration registration" below). Design 9.1 wrongly said configuration apply satisfies R2.3; it was corrected. Integrations stay out of the governance document because they carry a credential identity.
- *Supported lifecycle operations (R27.19, R27.20):* agents ACTIVE to DRAFT or RETIRED, DRAFT to ACTIVE or RETIRED, SUSPENDED to RETIRED only; use cases ACTIVE to DRAFT, SUSPENDED or RETIRED, DRAFT to ACTIVE or RETIRED, SUSPENDED to ACTIVE, DRAFT or RETIRED; RETIRED is final for both. An agent enters and leaves SUSPENDED only through suspend and resume.

**The two S2 timing tests.** `tx.helpers` "two execution transactions run concurrently": the assertion `['a-start', 'b', 'a-end']` is unchanged. It used an 80 ms head start and a 300 ms sleep. A now signals once it is open and holding L1, B starts only after that signal, and A stays open until B has run inside its own transaction, so if shared mode serialized B behind A, A would wait for B and fail. No timer decides the order. `K-02` intake: the original delayed the real COMMIT by a timer (4 s) and slept 2.5 s, so a stall under load could let the COMMIT land before the assertions. My first edit only lengthened both numbers, which is not a proof, and is replaced. The test-only fault driver now takes an optional gate: the real COMMIT is forwarded when the test opens it. The test asserts, from `pg_stat_activity`, that exactly one server transaction is `idle in transaction` with a transaction ID (it has written and is neither committed nor rolled back) after the 504, again after the 409, and then opens the gate and waits for the row with `vi.waitFor`. A mutation that forwards the COMMIT immediately fails the test. The execute variant in the same file still uses a timer and could be changed the same way.

## S3 closeout (round 2)

- **Rule-ID non-reuse.** No migration. A removed rule's ID is reserved from existing durable history: `CONFIG_ENTITY_REMOVED` audit events for `POLICY_RULES`, any Decision or Approval whose `applicable_rule_set` names it, and any `REEVAL_APPLICABILITY` finding of kind RULE. The check runs under exclusive L1 before any write, so a reusing document applies nothing, and the preview reports it. Revisions of a live rule stay allowed. Tests: `rule-id-reserve.test.ts`.
- **Tier display (R7.2, R7.3).** A "Risk tier" Governance section shows the guideline text, the consequences from `tierConsequences()`, and the actions needing approval (computed with the evaluator's own facts), before Save. The panel says the tier does not drive enforcement. R7.8 label (`TierBadge`, `TierLegend`) appears in the approval queue, Governance use-case table, proposals, configuration editor and preview, and the tier section. The evidence export has no tier field; a test asserts that. Agent detail, dashboard, MCP read API and limitations view (S5) still owe R7.8. Web wording lives in `tier-text.ts`, checked against `requirements.md` by a unit test.
- **K-02 execute side.** The test-only fault driver's `delayCommit` takes a `holdUntil` gate. The transaction is shown unresolved via `pg_stat_activity` (`idle in transaction`, `backend_xid` set) before the gate opens. The lookup-by-key K-02 test still uses timers.
- **R2.3.** Proposal in `docs/proposals/R2.3-integration-registration.md`, approved with one change (below).

## R2.3 integration registration (approved with a change: credentials never reach browser JavaScript)

- **Split.** The application registers METADATA (Administrator, session, CSRF, Origin, exclusive L1, one transaction with its audit event). The operator command line issues and revokes CREDENTIALS. No application route accepts, creates or returns a key, and the app database role has no privilege on `key_hash` (column-level grants, checked on a disposable database). A registered integration has `key_hash NULL` and cannot authenticate.
- **R2.3 coverage.** name, Vendor, version, owner, description and status are all recorded and all required (R2.4 names each missing field). The Agent link is extra: it is what a credential maps to (R9.1). No conflict with this split was found: R2.3 asks only for metadata, and credentials are R9.1 and R17.1 matters.
- **Backfill.** The seed document declares no integration version and no integration owner (`config/governance.seed.json`, `SeedConfigSchema.integrations`). Neither was invented: migration 0005 adds nullable `version` and `owner_account_id`, the operator-seeded row keeps NULL, and the view shows "not recorded". A DB check requires complete metadata for any row with `registered_by` set (application-registered). **Decision needed from the user:** the integration version and the designated human owner of the seeded integration (the agent's own version and owner exist, but copying them would conflate identities, so it was not done).
- **Credential rules.** 256-bit CSPRNG key, SHA-256 stored, plaintext printed once to the operator's stdout after commit. Issue refuses when a credential exists (a lost output is never re-issued automatically). Recovery: revoke then issue (same identity), or retire and register (new identity). Audit events use the integration ID as identity plus a short NON-unique hash label; neither is a credential. A test scans every text and jsonb column, the server log buffer and responses for each issued key.
- **Retirement.** Under exclusive L1: recheck the row (FOR UPDATE), set RETIRED, close every open LOCAL request of the integration (`scopeOf.integration`, excludes HOSTED), invalidate its tasks and approvals (reason LIFECYCLE), audit. One transaction: a failed audit write rolls back the retirement and every invalidation (tested with INSERT revoked). Completed effects, receipts and evidence stay; nothing is restored. Hosted-model requests keep their S4 release-time contract.
- **Gateway rechecks.** `authenticateIntegration` runs before any lock, so intake and execute now re-verify the presented credential first thing inside their transaction (after L1), and status reads verify as the last step. A retirement or revocation committed before that point means a 401 with no evaluation, no request, no receipt (R9.5). Mutation checks: removing the intake, execute or status recheck, or the closure, each fails the tests that name them.
- **Reason Code decision.** Superseded: see "Retirement reason code: INTEGRATION_RETIRED" below.
- **Demo console.** It binds to the single ACTIVE integration that has a credential, and refuses with `integration_ambiguous` if there are several (it previously picked the lowest ID, which a second integration would have silently changed).
- **Rotation scope.** Retire-and-register. The replacement is a new identity with no automatic transfer. Not transparent rotation.
- **K-02 lookup test** now uses the commit gate; the unresolved transaction is shown from `pg_stat_activity` before the gate opens.
- **Test hygiene.** `retired-suspension` now filters to its own suspension row (other files leave rows), and `resetBaseline` restores the draft Tool. H-03's extra integration is retired at the end of that file.
- **Executed verification (final tree, `npm run ci:local`, exit 0, log `.local/logs/ci-r23.txt`).** Unit: core 94, agent 81, mcp 13, server 106, web 16. DB: 409 passed in 38 files. e2e: 19 passed. `integration-registration.test.ts` alone: 21 passed. Migration 0005 up/down/up and its grants were verified on the disposable `pgg_updown_migrate_check` database and on `pgg_test`; `pgg_dev` was NOT migrated and is still at 0004. V-01 (Docker) and V-02 (remote CI) remain unverified.

### R2.3 closeout decisions (round 3)

- **Seeded integration: interpretation.** R2.3 reads "WHEN an authenticated Administrator registers an Integration, THE System SHALL record its name, Vendor, version, owner, description, and status." R2.4 reads "IF a submitted Model, Vendor, or Integration record omits a field listed in criteria 1 to 3, THEN ... reject the record". Both are triggered by registration or submission, so complete metadata is mandatory for every application registration and is not required of a record that predates it. The operator-seeded integration is documented as a **legacy record predating application registration**, with version and owner left unrecorded (nothing copied from the agent, nothing invented), and it was not modified. **Remaining gaps for that row:** R2.7 (inventory lists Integrations with their owners; the view is S5 and the row has no owner) and R2.8 (assets only through explicit registration). R2.3 is therefore satisfied for registrations, and NOT claimed for the legacy row. `pgg_dev` was not migrated.
- **Retirement reason code (round 3 finding, now resolved).** The glossary defined AGENT_NOT_REGISTERED only as "no registered Agent matches the authenticated caller" and the evaluator returns it for a non-active integration only as a side effect, so it did not explicitly cover retirement. Resolved below by an approved dedicated code.
- **Design 9.1** correction approved: R2.3 is satisfied through application metadata registration with operator-only credential issuance, not config/apply. Credentials stay out of the browser and the governance document.
- **Revoke then issue** is a destructive credential replacement: the old credential stops immediately and cannot be recovered. It is not automatic re-issue and not a transfer to a new integration. README example now creates the key file owner-only (`umask 077` in a subshell) in a private directory outside the repository.
- **Credential races.** Issue and revoke run under exclusive L1 with the row locked `FOR UPDATE`, and issue is conditional on `key_hash IS NULL`. A new test runs two simultaneous issues (exactly one wins, only its key authenticates, one audit event) and a revoke racing an issue (the final hash always equals the committed state, and a revoked key never works). Existing tests cover a revocation racing an in-flight execute (the in-transaction recheck refuses it). `integration-registration.test.ts` now has 22 tests, all passing. No other code changed in this round, so the full-suite results above stand.

### Retirement reason code: INTEGRATION_RETIRED (explicitly approved semantic correction)

- **Decision.** Requests closed by an integration's retirement carry the dedicated Reason Code `INTEGRATION_RETIRED`. `AGENT_NOT_REGISTERED` is not broadened (its glossary text is unchanged). This is a semantic correction approved by the user, not a new behavior invented in implementation.
- **Amendments (smallest consistent set).** requirements.md glossary "Reason Code": the code is added to the list and one definition sentence is added. **No numbered acceptance criterion was added or changed.** The glossary list goes from 32 to 33 codes (`REASON_CODES.length`, and the test that compares the list with the glossary). Design 4.5 gains one event row, and the R2.3 amendment text names the code. Code: `reason-codes.ts`, one explanation template, and the closure constant in `governance/integrations.ts`. Tests: the closure tests now assert the new code, and core tests assert it takes no part in any precedence table and is not a generic-for-agents lifecycle code (R11.12 names four codes and is unchanged). Traceability: R2.5 (status change) and the glossary.
- **Separate concepts, each tested.** (a) A caller using a retired integration's credential gets only `401 {"error":"unauthorized"}`, with no code or identity information. (b) Authorized users see `INTEGRATION_RETIRED` in request metadata (timeline) and in the closure audit events, with `closure: INTEGRATION_RETIRED` and the integration ID. (c) Revoking a credential alone closes nothing and sets no reason (test: the AUTHORIZED request stays AUTHORIZED).
- **Preserved.** Intake and execution precedence tables are unchanged (the code is written only by the closure path, never selected by precedence). Completed effects, receipts and evidence are untouched, and hosted-model requests are still excluded.

### Requirement and fixture exceptions register

- **EX-1: legacy seeded integration** (id `00000000-0000-4000-8000-0000000000e1`, operator-seeded, predates application registration). Version, owner and registration provenance are unrecorded and are NOT invented (nothing copied from the agent). R2.3 and R2.4 are implemented for new application registrations and are not claimed for this row. **R2.8 is not claimed for the legacy seed.** **S5 inventory (R2.7, R2.10, task 24) must display "Owner not recorded"** (and "Version not recorded") for it if it still exists, never an invented owner. It has not been retired and `pgg_dev` was not touched. **It must be resolved before the final submission (task 31), either by an explicit authenticated registration path (retire and register again) or by a separately approved fixture/bootstrap policy. It must not be carried silently into a claim of complete requirements compliance.** It does not block S3 acceptance.

### Verification evidence for this correction (exact)

- Full `npm run ci:local` at commit `6c510c6`: 409 DB tests in 38 files, 19 e2e, 306 unit (core 94, agent 81, mcp 13, server 106, web 16) passed.
- `integration-registration.test.ts` at commit `461a84e`: 22 passed.
- After the `INTEGRATION_RETIRED` correction only the targeted files listed in the commit message were run (see the S3 checkpoint entry in tasks.md). No new aggregate full-suite total is claimed.

## S4: hosted drafting, unknown outcomes, authorized release and the outbox (tasks 17 to 19; checkpoint 21 awaiting review)

**What exists.** The model adapter (plain `fetch`, `redirect: 'error'`, abort at the model timeout, no retry, an assertion that no governed transaction is open) with the design 6.1 classification; a deterministic default fake provider in `src` (no script surface, no network, no credential); a server-owned operation registry (draft tool = HOSTED, publish tool and refund tool = LOCAL_WRITE) that alone decides the class; the Dispatch Reservation in both T_intake (ALLOW) and T_reserve (an approved request through `/execute`); T_result with bounded, idempotent recording; the dispatch sweeper; the release classifier (core, pure) and T_release; `POST /gw/v1/actions/{id}/release` and the Requester's `POST /api/v1/requests/{id}/release`; the agent's drafting and publishing intents; the draft preview, the hosted state labels and the outbox view; migration 0006; seed additions (Permissions for both tools and the EXTERNAL_COMMUNICATION approval rule).

**Decisions applied (preflight D1 to D9).** Recorded in design "S4 amendments" and requirements R33.4. Specifics worth knowing:
- **Where the one provider call can happen.** Only `runHostedCall`, reached only from `runIntake` or `runExecute` after the reservation COMMIT was acknowledged. `runIntake` and `runExecute` call it OUTSIDE their try blocks, so an uncertain COMMIT lands in reconciliation, which returns status only. Release, the dispatch sweeper, reconciliation and governance have no import path to the adapter: a lint rule (with a negative fixture) AND a test that follows value imports transitively.
- **Durable attempt identity.** `execution_attempts` stays append-only. The dispatch row's `attempt_id` is the dispatch attempt identity; each terminal outcome is a new row with `dispatch_attempt_id` (composite foreign key with `request_id`). Unique indexes: one dispatch row per request, one terminal outcome per dispatch attempt. `late_results`, `model_outputs` and `draft_checks` are unique per dispatch attempt and append-only.
- **Result recording (D5).** `RESULT_RECORD_ATTEMPTS = 3`. After an ambiguous COMMIT the durable outcome row is read first (the same bounded re-check as every other uncertain commit); a result whose first write committed is returned as recorded and is not late. If the sweeper won, the status stays OUTCOME_UNKNOWN and only sanitized metadata (outcome class, length, digest) goes to `late_results`. If recording stays unavailable the request is left DISPATCHED and the answer says `outcome_unknown`.
- **First release is the status.** There is no counter or flag. The attempt that wins the request row lock and performs the guarded `RESULT_RECORDED -> EXECUTED | OUTPUT_WITHHELD` update is the first release; the existing transition trigger rejects any other move. Concurrent attempts wait on the row, then see the committed status and take the later-release path. An undetermined or infrastructure outcome changes nothing, so the next attempt is again a first release.
- **"Applicability cannot be determined" at release** is defined as: the request's stored Rule Scope values are unreadable (the same notion that blocks requests in S3). Tests make them unreadable in the database, as I-03 does.
- **Retirement (D3).** The release recheck reads the originating integration's status directly, so the Agent being ACTIVE does not hide a retirement. Agent-path release still fails with the generic 401 through the credential recheck. Retirement now also closes pre-dispatch hosted requests; the old action-class filter was removed. DISPATCHED and RESULT_RECORDED are never in the open set.
- **Schema amendment (D2).** `params` values may be up to 2,000 characters for the key `message` only (256 for every other key). The drafting payload is exactly `ticket_id`, `ticket_subject`, `ticket_summary` and optional `instructions` (200 characters); the publication payload is `message` and the fixed destination `DEMO_OUTBOX`. Both are Material Parameters, so the approval digest binds the exact text and destination.
- **Audit summary (R15.7)** is metadata only: operation, outcome class, output length, output SHA-256, draft-check version and result counts. The prompt template version (`draft-v1`) is recorded on the reservation event. No prompt text, output text or provider body is audited, logged or exported (tests scan the audit events, decisions, logs and the evidence bundle).
- **Seed.** Permissions `...0204` (draft, WRITE) and `...0205` (publish, EXTERNAL_COMMUNICATION), and rule `RULE-EXTERNAL-COMMUNICATION-APPROVAL` (REQUIRE_APPROVAL, Business Owner). R7.4 does not make EXTERNAL_COMMUNICATION high-impact; R28.3 is satisfied through R7.5 by this explicit rule.

**Verification (exact, executed).** Final full `npm run ci:local` on the working tree that was then committed unchanged as `cf98111`, `28908a8` and `d9bf968` (only this notes file and `tasks.md` were edited after the run ended): exit 0 (log `.local/logs/ci-s4-final.txt`). `check:secrets` (250 files), `check:mcp-deps`, `check:test-code` with self-tests, lint, `lint:selftest`, typecheck and build passed. Unit: core 109, agent 88, mcp 13, server 139, web 16 (365). Server DB tests: **472 passed in 48 files**. e2e: **21 passed** in Chromium against `pgg_e2e`. These are the executed runner totals. The S4 test files and what they cover:
- Unit: `H-01.adapter` (27: the whole classification table against a real local HTTP server, the injected timer for the abort, DNS and TLS), `release.boundary` (4), `bootstrap` (2); core `release.classifier` (5) and `draft` (9); agent `draft` (7).
- DB: `H-02.hosted` (8), `C-09.no-locks` (3), `H-09.unknown-outcomes` (14: K-04, H-09, the sweeper, recording, A-01 for hosted), `K-03.crash` (2: K-03 and K-05, real SIGKILL of a child process, provider calls counted by a real local server), `H-15.reservation` (5: H-15 and H-17), `H-16.concurrent-release` (5), `H-release` (13: H-05, H-06, H-08, H-11, H-12, H-13, H-14, S-03), `H-release.integration` (4: D3), `H-outbox.registry` (6), `H-timeout.caller-abort` (1: D7), migration 0006 in `migrations.updown`.
- e2e: `s4-draft`, `s4-outbox`.
- Mutation checks (each restored): ignoring a retired integration at release (fails 3), making a first-release denial non-permanent (fails 3), turning a policy-engine exception into a denial (fails 7), classing an already-recorded result as late (fails the idempotent-recording test), removing the adapter's transaction assertion (fails C-09), and dispatching after an uncertain reservation COMMIT (fails H-17).

**Failures seen on the way, recorded as observed.**
- The first full DB run after the seed change failed 7 tests: the `tools` omission test and an intake test used the draft tool as "a tool nothing refers to / holds no Permission", which is no longer true (fixed in the tests), plus the migration list tests that did not yet know 0006.
- `rule-id-reserve` and `config.removal` (policy-rule removal) timed out at 30 s in some full runs while the machine's load average was above 250 (other applications). Both pass alone and in other full runs. Their cost grows with the number of open requests other files leave behind, so the new files close theirs (`closeOpen`).
- A latent flake in S2 tests: a random UUID can contain the string `1250`, which a "no amount in the response" assertion matched. The assertions now strip identifiers first.
- `check-mcp-deps` timed out once (5 s default) under the same load and passed alone.
- The e2e spec that retires the demo agent (final by design) sorted before the S4 specs; it is renamed `zz-s3-retired.spec.ts` so it runs last. One S3 e2e locator matched two alerts and now uses `.first()`.

**Operations commands for `pgg_dev`, reported and NOT run (separate approval).**
1. Migrations 0005 and 0006 are both pending there (`pgg_dev` is at 0004): `npm run db:migrate` (the `tsx --env-file=.env apps/server/src/db/migrate-cli.ts up` command; it never resets data). Verified up/down/up on a disposable database; 0006 refuses to go down while hosted evidence exists.
2. Seed additions for an existing environment go through the audited Configuration editor (Administrator, Governance > Configuration): load the current document, add the two Permissions and the rule from `config/governance.seed.json`, preview, and apply. No SQL.
3. EX-1 (the legacy seeded integration) is unchanged by any of this.

**Limits and open points kept visible.**
- The live-provider demonstration (task 20) is not implemented and no external call is authorized. `MODEL_*` stay empty; the e2e stack forces them empty.
- The dispatch lease heartbeat column exists but is not updated: the sweeper decides from `dispatched_at` (task 18.1 text).
- A stored result has no expiry other than the environment generation (design 3.7); the S3 comment "S4 defines their expiry" is resolved by that statement.
- The agent keeps its 8 s timeout against a 30 s model timeout, so a slow real provider is reported as an unconfirmed, in-progress draft that the user polls ("check my draft"); a caller abort never repeats the request (D7, tested).
- The demo console relay (`/api/v1/demo/chat`) times out at 20 s.
- `phrase_lists` (versioned, governed) is S5: S4 uses the in-code `demo-phrases-v1`. The draft checks are limited demonstration checks and not a claim of content safety. Monitoring alerts on them are S5.
- R7.8 labels on the S5 views, EX-1 (blocks final submission), V-01 and V-02 remain open as before.

## Verification policy from the S4 review onward (user instruction)

This policy supersedes the earlier instruction to run full verification at every slice checkpoint.

**Development verification.** For each feature or fix: run its new or changed unit tests; run the directly affected existing regression tests; run focused DB or HTTP integration files when persistence, authorization, transactions or API behavior change; run only the relevant Playwright spec when a browser journey changes; run the applicable lint and typecheck and the lightweight safety checks; run the migration and grant tests when schema or privileges change. Affected existing paths are tested too. Unrelated suites are not run to raise a count.

**No automatic full-suite closeout.** No `ci:local`, all-DB-files, all-e2e, three-consecutive-run or broad mutation campaign at a feature or slice checkpoint. Documentation-only edits do not repeat unchanged verification. Bugs get focused regression tests. Mutation checks are optional and targeted.

**Cross-cutting changes** (shared authentication, authorization, governance locking, transaction helpers, dispatch or release, broad schema behavior): identify the affected regression set and run that set. A full suite before the final gate needs a stated concrete reason and the user's approval first. Runs are not silently broadened.

**Full verification stays intact.** No tests deleted or skipped, no assertion weakened, no timeout raised to get a green run, no check removed from `ci:local`.

**Checkpoint reports** state: tests actually run and their results; what was intentionally not rerun; which earlier baseline evidence is carried forward; known failures, flakes and deferred full-regression verification. A selectively tested commit is never described as "the full suite passes".

**Final release gate.** After the last implementation phase and fixes, the final candidate gets the complete unit, integration/DB, e2e, build, lint, typecheck, secret, dependency-boundary and test-artifact verification. Failures are resolved and the affected tests rerun, with broader reruns when the fixes warrant it. No final submission or compliance claim is made before this gate passes and the blocking exceptions (EX-1, V-01, V-02 and the open R7.8 labels) are resolved.

### Retained baseline at the end of S4 (historical evidence, not rerun)

- **Implementation commits:** `cf98111`, `28908a8`, `d9bf968`.
- **Source:** `.local/logs/ci-s4-final.txt`, one `npm run ci:local` run, exit 0, started about 00:48 and ended 01:02 on 2026-11-15. The only tracked files modified after the run started were this notes file and `tasks.md` (checked by file modification time, not by content hash). The commits were made at 01:09.
- **Reported results:** unit 365 (core 109, agent 88, mcp 13, server 139, web 16); DB 472 passed in 48 files; e2e 21 passed; static checks passed (`check:secrets` 250 files, `check:mcp-deps`, `check:test-code`, lint, lint self-test, typecheck, build).
- **How the DB total was obtained:** the 472 tests in 48 files come from one `vitest run -c vitest.db.config.ts` invocation (`fileParallelism: false`, shared database, 601.76 s). It is not a sum of file-by-file runs. File-by-file runs (one vitest file per command, used under heavy machine load) were done during development, but their terminal output was not retained, so they are not part of this baseline and their counts must not be added to it.
- **Per-file S4 counts** in the S4 section above (for example `H-02.hosted` 8) were reported from those file-by-file runs. The retained final log shows only the DB summary line, so those per-file counts and the K-03/K-05, H-15/H-16/H-17 and D7 results are individually confirmed only through the single-invocation pass of all 48 files. The six S4 mutation checks have no retained log either.
- **Earlier runs in the same session, retained:** `db-s4-1` (7 failed of 468 in 47 files, test expectations that predated the seed change and migration 0006), `ci-s4-2` (DB 470/47 files passed, 2 e2e failed), `ci-s4-3` (DB 2 failed of 472: the `1250` UUID flake in `H-03.receipts` and a 30 s timeout in `rule-id-reserve`), `ci-s4-4` (DB 472 passed, 1 e2e failed on a strict-mode locator in `s3-governance`). `ci-s4-final` is the first run in which every stage passed. It was not repeated, and no claim of repeated stability is made.
- **Known flakes carried forward:** 30 s timeouts in `rule-id-reserve`, `config.removal` (policy-rule removal) and `operator.seed` under heavy machine load, and one 5 s timeout in `check-mcp-deps`. They are attributed to load and are not fixed. Timeouts were not raised.
- **What this baseline does not cover:** any commit after `d9bf968`. Later commits are covered only by the targeted verification they report.

## S5: monitoring, read-only MCP, views, accessibility (tasks 22 to 25, checkpoint 26)
Authorized after the S5 preflight with decisions D1 to D10, recorded in design "S5 amendments" and tasks.md before implementation. Verification followed the **targeted, change-based policy**: no `ci:local`, no all-DB-files run, no all-e2e run, no repeated full run and no broad mutation campaign was made for S5. The S4 baseline (`ci-s4-final`, `d9bf968`) is carried forward unchanged and is NOT a claim that S5 commits pass the full suite. The complete regression is the final-candidate gate.

**How it works (what a reviewer should know).**
- **Monitor.** `apps/server/src/monitor/worker.ts`. Each scan (5 s) ingests facts newer than `min(now - 5 min, last_scan_at - 5 min)` (clipped to 24 h) and evaluates windows from the source tables by TIME. A fact is claimed by inserting it into `monitor_processed(source_type, source_id)` in the same transaction as the Alert change. Several instances, repeated scans and late commits therefore neither miss nor double count (M-02). Audit `seq` is never used as commit order. Phases are separate transactions: a phase whose inputs cannot be read leaves its checks "not evaluated" with a stable reason code, and stored progress only advances when both ingestion phases completed.
- **What is counted (D3).** `usage_facts` copies each invocation-start fact (as first built: a HOSTED `DISPATCHED` row = one model invocation; a LOCAL `COMMITTED` or `ROLLED_BACK` row = one tool invocation) with the units and configuration version in effect when the attempt began. Reads, matching retries, status reads, receipts and terminal hosted rows are not facts. **Superseded by the S5 repair (last section of this file):** the gap described here (a local attempt whose T_close failed left no row) is repaired by a durable start per attempt, and the "few moments" price-window description is withdrawn: it was not derived, and the mechanism was a timestamp inference described in the repair section.
- **Data volume (D7).** The `record_count` of the authoritative `EXECUTION_COMMITTED` audit event of a LOCAL_READ, once per request. Design 7.4 said the counts come from `decisions` and `execution_attempts`; reads write no attempt row, so this is the amendment.
- **Alerts.** One open Alert per `(check, agent, resource, operation)`; a later match updates `observed_value`, `last_seen_at`, `last_config_version`, and attaches evidence (unique per source, capped at 500). `first_seen_at`, the threshold, window, `config_version`, `first_observed_value`, owner and the evidence are immutable (database trigger). A resolved or false-positive Alert is final, and a new match opens a new Alert. Owner attribution comes from the use case's owner for the default role when the Alert is created; none means "unassigned". Severity and the recommended action kind are in the versioned configuration (editable through the validated API, shown read-only in the form). Implementation defaults, not approved values: MON-UNAPPROVED-TOOL and MON-OUT-OF-SCOPE-DATA recommend `SUSPEND_AGENT`; the rest `REVIEW`.
- **`MON-OUTPUT-CHECK` is the eighth check** (the seven that raise Alerts are the other seven). It is evaluated **at write time**, inside T_result: `checkDraft` (`packages/core/src/draft.ts`) is called from `resultTx` (`apps/server/src/execute/hosted.ts`) and records a failing draft (R18.8) in `draft_checks` (length result, matched phrase entries, `phrase_list_version`, `check_config_version`); it raises no Alert by itself, and `MON-OUTPUT-DRIFT` (which raises one) reads those rows. The active phrase list and length bounds are read inside T_result (D8) and stored with the exact `demo-phrases-v<N>` identifier and `check_config_version`; edits rewrite nothing. **Its monitor status** (`monitor_check_status`) is set by the same scan phase as MON-OUTPUT-DRIFT, so it reports whether the scan could read `draft_checks` (source readability), NOT whether the write-time check itself ran. "Not evaluated" (a stable reason code, shown in the Monitoring view) is kept distinct from a successfully evaluated zero.
- **The view role (D6, "keep monitor/read modules from retrieving model output").** Migration 0007 adds the NOLOGIN role `pgg_view` (the application role is a NOINHERIT member, so it only takes effect through `SET LOCAL ROLE`). The monitor, the dashboard and views, the audit search and five of the six read API routes run as it. **Correction:** `/api/v1/read/approvals/pending` and the token authentication run on the application connection as `pgg_app`, not as `pgg_view` (`listApprovalTasks` is the function behind the UI approval queue and returns no digest or parameters; `pgg_view` has no SELECT on `approvals`). It has no privilege on `model_outputs`, `late_results`, `dispatch_leases`, sessions, requester references, idempotency mappings, `mcp_tokens`, approvals, receipts, `password_hash`, `key_hash`, Material Parameters or request digests. An import lint rule (with negative fixtures) and a transitive-import unit test are the first layer, because raw SQL bypasses them; this role is the second. V-03 proves it: a sentinel in stored drafts appears in no surface and no log, the whole sweep and the monitor still work after SELECT on the stored-output tables is revoked from the application role, and the database refuses 24 statements under the view role. `RESET ROLE` is possible for code that deliberately wants it; the boundary is the role the code runs as, not a claim that a hostile module cannot escape.
- **One visibility definition (D6).** `views/visibility.ts`: all-object roles (Administrator, Reviewer, Auditor), an Accountable Owner (only assigned use cases; a role name alone grants nothing), anyone else (own requests). The existing `/requests`, `/requests/:id/timeline` and `/outbox` now use it too, so an owner role no longer sees every request (a deliberate tightening of S2 behavior; V-02 and the S1/S2 specs cover it). `A-04.audit-controls` was updated: its old assertion "no route mentions audit" became "every audit route is GET only", because S5 adds read-only audit search and an MCP audit timeline.
- **Tokens (task 23).** `pggr_` + 256 random bits, SHA-256 stored, 8-character display prefix, 7 days by default and at most 30 (CHECK constraint), revoke once and never delete. The application role can read only the columns it needs to authenticate (no issuer) and can update only `last_used_at` (at most once a minute); it cannot create or revoke a token and no route does. Wrong credential types (a cookie, an integration key, anything not `pggr_`) are refused on the read API and recorded; a token is refused everywhere else. Audit payloads use `record_id`, not `token_id`, because the redaction module drops keys that contain "token".
- **MCP process (D1).** `apps/mcp`: six tools with validated, bounded inputs; reads `PGG_API_URL` and `PGG_MCP_TOKEN`; talks to one origin (`https`, or `http` only for loopback); `redirect: 'error'` so a redirect is reported and the credential is not forwarded (tested against a real second server that received nothing); error text is fixed; nothing but the protocol on stdout; a bad configuration exits 1 naming the variable, never the value. `npm run -s` is required for the operator command so npm's banner stays out of the token file (`npm run` writes it to stdout).

**Targeted verification actually run (S5, on the final tree unless noted).**
| Area | What ran | Result |
| --- | --- | --- |
| Static | `npm run lint`, `lint:selftest` (10 negative fixtures), `typecheck` (all five workspaces), `check:secrets` (297 files), `check:test-code`, `check:mcp-deps` | all passed |
| Core unit | `monitoring.test` (17), `draft.test` and `schemas.test` | 40 passed in 3 files |
| Server unit | the whole `vitest.unit` config (includes `bootstrap` and `release.boundary`, both extended) | 156 passed in 8 files |
| Web unit | `a11y.test` (8) with the existing `text` and `tier` tests | 24 passed in 3 files |
| MCP unit | `mcp.test` (13, incl. a real stdio process and a real redirect), `check-mcp-deps.test` alone (12) | passed (see flakes) |
| New DB and HTTP files | `M-01` 10, `M-02` 7, `M-03` 15, `M-04` 10, `T-01` 10, `T-02` 2, `O-03` 6, `V-02.visibility` (the test) 6, `V-03` 4, `migrations.updown` 9 (one invocation, after the scan-time bound fix below) | 79 passed in 10 files. `M-02` then gained one regression test and passed alone with 8 (80 if the combined run were repeated; it was not) |
| Regression, hosted result path (T_result changed) | `H-02.hosted`, `H-09.unknown-outcomes`, `K-03.crash` (real SIGKILL), `C-09.no-locks`, `H-release`, `H-outbox.registry` | 46 passed in 6 files |
| Regression, human routes and grants | `Q-02.http`, `timeline.order`, `export.contract`, `expiry.label`, `B-02.session`, `db.roles`, `operator.seed`, `A-04.audit-controls` (updated), `H-16`, `H-15` | all passed (A-04 after the update above) |
| New browser specs | `U-01.a11y` (6 in the retained log; a 7th, the axe positive control, was added after that log and ran only in the session), `s5-monitoring` (1), `s5-views` (3) on a fresh `pgg_e2e` | **Retained log `s5-e2e-new.txt`: 10 passed.** The "11 passed" earlier reported was session-only |
| Regression, browser | `B-01`, `s1-flow`, `s2-approval`, `s2-refund`, `s3-governance`, `s4-draft`, `s4-outbox` | 20 passed |
**Evidence of the original S5 closeout, by kind (corrected).** *Retained logs* (`.local/logs/`): `s5-db-new.txt` (11:37, 78 of 79: the T-02 flake), `s5-db-new-final.txt` (12:05 to 12:07, 79 of 79 in 10 files), `s5-e2e-new.txt` (11:45, 10 passed). *Session-only* (observed, no retained log): the core, server and web unit runs, the MCP tests, the hosted and human-route regressions, the 20-spec browser regression, the static checks, `M-02` alone with 8 tests, the 7th U-01 test, and any e2e run after the last `worker.ts` change (12:05:11). Every run was on the uncommitted working tree; no tree hash was recorded at run time, so a log is tied to the commits (`7342b9c`, `b5a59cd`, `1ea8317`, tree `c4737f8`) only by timestamps. The retained 79-test DB run used the final `worker.ts`; `M-02.ordering.test.ts` was edited after it (12:07:45).
**Intentionally not rerun:** `ci:local`, the other ~35 existing DB files, `zz-s3-retired`, the agent workspace (unchanged), repeated runs, mutation campaigns. The existing browser specs were run because the shell (navigation, headings, focus) changed for every journey.

**Migration verification (original closeout; the repair added 0009, see the last section).** `migrations.updown` runs 0001 to 0008 up, down and up on the disposable `pgg_updown_migrate_check`, reverts one at a time, checks version 1 of the monitoring configuration equals the code's defaults byte for byte, the 0007 and 0008 least-privilege grants (including that `pgg_view` has no privilege on the stored-output tables or any credential column), the immutability triggers, and that each down migration refuses while evidence exists (an alert, a usage fact, a non-default configuration version, a token record) without deleting anything. The disposable `pgg_test` and `pgg_e2e` databases were migrated by the test global setups. **`pgg_dev` was not touched and is still at 0004.** Reported, not run, for separate approval: `npm run db:migrate` applies 0005 to 0008 (it never resets data); the monitoring defaults are inserted by migration 0007, so no seed or Configuration-editor step is needed.

**Dependency review.** Installed: `@modelcontextprotocol/sdk` 1.32.2 (MIT) and its peer `zod` ^4.6.7 (already in the tree) in `apps/mcp`; `@axe-core/playwright` 4.14.0 and `axe-core` 4.14.0 (MPL-2.0, development only) at the root. The `apps/mcp` tree is 98 packages (87 MIT, 7 ISC, 3 BSD-3-Clause, 1 BSD-2-Clause); none is `pg`, `kysely` or `@pgg/server` (`check:mcp-deps` passes); `npm install` reported 0 vulnerabilities; no unrelated package was added; no project license was created or changed. **Third-party notices needed later (task 30):** the SDK and its transitive packages (MIT, ISC, BSD) for anything that ships `apps/mcp`, and axe-core and `@axe-core/playwright` (MPL-2.0) if development tooling is described or redistributed.

**Manual accessibility and theme checks (original closeout): NOT RUN.** No person has done the keyboard-only walkthrough with a screen reader, a zoom and reflow check, or the Halloween-theme restraint review. *Update:* an agent-driven keyboard-only session was later performed (see "Checkpoint 26 manual checklist session" at the end of this file); it is not a person's review, and one item failed. Automated: axe-core with WCAG 2.2 A and AA tags found no violation on any view; the token contrast unit test and the keyboard-only Playwright runs passed. The input and control borders were 1.4:1 to 1.6:1 against a required 3:1 before S5 (axe does not check that criterion) and are now 4.8:1 or more.

**Flakes and anomalies seen while working, recorded as observed.**
- In one combined run of the new DB files, `T-02` once failed because `operator mcp-token list` exited 1; it passed alone and together with `T-01` immediately afterwards. The assertion now prints the command's stderr. Cause not established; the machine's load average was very high.
- The `apps/mcp` redirect test exceeded its time limit once, when two test commands were run at the same moment; it passed alone. Run test commands one at a time on this machine.
- `M-01` and `M-02` failed in the first combined run because two files used the same virtual timestamps in the shared database (append-only facts of one file stay for the whole run). Each test file now uses its own virtual year.
- Known and carried: the 30 s timeouts in `rule-id-reserve`, `config.removal` and `operator.seed`, and the 5 s timeout in `check-mcp-deps`, under load.

**Defect found by the targeted runs and fixed.** The monitor's ingestion window and its repeated-denial window were not bounded above by the scan clock. When facts stamped in a later virtual year (another test file's) already existed in the shared database, a scan counted them, and `M-01`/`M-02` failed depending on file order. In production the same gap would let a fact stamped after the scan's `now` (clock skew, or a late commit) be counted before its time. Both queries are now bounded by `<= ctx.now`. `M-02` has a regression test for facts stamped after the scan clock.

**Limits and open points kept visible.** EX-1 still blocks the final submission (shown, not resolved). V-01 and V-02 are unchanged and NOT RUN. Task 20 is not implemented. The dashboard is not the landing page (the demo console still is, because the existing journeys depend on it). Severity and recommended action are in the versioned configuration and editable through the API; the form edits thresholds, windows, costs, length bounds and phrases only. No notification is sent for an Alert (it is shown). The Monitoring view shows alert evidence as source references (type and the last eight characters of the ID, with a Timeline link) and never the content of a draft. No Chromium-independent browser was used.

## S5 repair: durable invocation starts, price attribution and documentation corrections (before checkpoint 26)
Triggered by the S5 acceptance-gap review. Scope: the minimal repair only. No S6, no `pgg_dev` migration or configuration apply, no Docker, no GitHub Actions inspection, no live provider call, no push, no LICENSE. EX-1, V-01, **V-02 (the exception: the remote GitHub Actions run)** and the existing evidence limitations are unchanged. **Naming:** `V-02.visibility` below is the S5 test file; it does not touch the V-02 exception, and passing it says nothing about the workflow.

**What was wrong (from the review, now stated precisely).**
- *Lost start.* `T_close` was the only writer of a local attempt's row after a rolled-back commit point. If it failed (lock timeout, statement timeout, audit write failure, connection loss) or the process died, no row existed and the attempt was never counted. Characterized RED first (`s5r-red.txt`): zero facts after a failed `T_close`.
- *Price by inference.* The price and version of a fact were not read when the attempt began. The monitor derived them later from `configInEffect(configs, attempt.created_at)`, comparing two `now()` values, each the START of its transaction (before the lock is granted). An attempt that began before an edit began but took the shared lock after the edit committed was priced under the older version. The gap is the time between `BEGIN` and the lock grant (normally milliseconds; no tighter bound is claimed). The earlier "few seconds" and "few moments" wording was not derived and is withdrawn. The per-scan configuration list is not a long-lived cache; its staleness reduces to the same race. Characterized RED first: version 1 / 1.0000 where version 2 / 3.0000 (local) and 2.5000 (hosted) were correct, with the precondition (the attempt began before the edit began) asserted.

**What was built** (decisions of the reviewer: one start per execution attempt, retries count separately, fail closed, a new migration, no timestamp inference as the sole basis).
- Migration `0009_usage_starts` (up and down; down refuses while a start or an attempt row referencing one exists): `usage_starts`, append-only, `pgg_app` SELECT and INSERT, `pgg_view` SELECT; `execution_attempts.start_id` (nullable, references the start, CHECK equal to the attempt's own ID); the `usage_facts` to `execution_attempts` foreign key is dropped (restored by down).
- `T_start` (`execute.ts` `recordStart`, `execute/usage-start.ts`): before the commit point, an AUTHORIZED LOCAL_WRITE request of this integration and requester is recorded as started and priced in one short transaction (shared L1, request row NOWAIT). The commit transaction refuses a local attempt without a start (503 `start_not_recorded`); `T_close` and the COMMITTED row carry `start_id`. If the start cannot be written, or the monitoring configuration cannot be read, nothing runs and nothing is counted.
- Hosted: `insertReservation` reads the configuration and writes the start before the `DISPATCHED` row, in the same transaction (intake and T_reserve).
- Monitor: durable starts are copied into `usage_facts` (the primary key makes repeats and several workers harmless); an attempt row is a fact only when no start exists for that attempt (legacy rows, fixtures).
- Test-only: `faults.ts` gained `holdStatement` (pauses one statement of one transaction), `barrier.ts` gained `skip`.

**Behavior changes and limits to know.**
- An execute is now two shared-lock transactions. A governance mutation can serialize between T_start and the commit point, and the commit point sees it. The existing test `C-03` ("suspension started while an execute is paused at ANY of its statements") failed once for exactly that reason (retained in `s5r-reg-local.txt`); it was changed to pause the commit-point transaction (`skip: 1`), as it always meant to, and a new test in the same file pauses T_start. This is a change to an existing test, made deliberately.
- An attempt whose T_start committed while the request was AUTHORIZED, but whose request was settled before its commit transaction (a suspension closes every open request of the Agent; a concurrent attempt), is counted once and has no terminal row (approved; pinned by the new C-03 test).
- If a T_start COMMIT is unconfirmed and the start later proves to exist, that attempt did not run but is counted once: a bounded uncertainty of at most one start per uncertain commit, never repeated (approved). **No test exercises this path.**
- A retry after a transient commit-point or T_close failure counts separately, by decision.
- Attempt rows written before 0009 are **legacy data**, counted once through a fallback and priced by the timestamp lookup; that is not the current pricing rule.
- A hosted request that fails revalidation at execute never reached a reservation or provider call. `T_close` writes a LOCAL `ROLLED_BACK` row for it (no start). **That row is not a fact and carries no synthetic cost** (corrected after review: the first repair counted it as a tool invocation through the fallback). The fallback now counts a LOCAL row only when its request is a LOCAL_WRITE.
- An unreadable monitoring configuration now stops a hosted reservation before any provider call (previously it would have failed after the call, in T_result).

**Counting rules (approved by the reviewer).** (1) A local attempt counts once when its T_start committed: this holds even if its request was settled before its commit transaction (a suspension, a concurrent attempt), in which case it has no terminal row. (2) An unconfirmed T_start COMMIT that later proves to exist counts once: a bounded uncertainty of at most one start per uncertain commit, never a repeated count. This path is not exercised by any test. (3) Attempt rows written before migration 0009 are legacy data, counted once through a fallback and priced by timestamp lookup; that is not the current pricing rule. (4) A HOSTED request that fails revalidation at execute never reached a reservation or a provider call: `T_close` still writes a LOCAL `ROLLED_BACK` row for it (no start), and that row is NOT a fact and carries no synthetic cost; it is not a hosted tool invocation, a model invocation or a tool invocation. The legacy fallback counts a LOCAL row only when its request is a LOCAL_WRITE. Still counted: a durable local start (including a later suspension or crash), a committed hosted reservation (including a later unknown outcome), a retry after a transient failure as its own attempt, and old rows only through the legacy fallback.

**Eight checks (accepted reconciliation).** REPEATED-DENIAL, UNAPPROVED-TOOL, OUT-OF-SCOPE-DATA (`ingestDecisions`), DATA-VOLUME (`evalDataVolume`), TOOL-USAGE (`evalToolUsage`), COST (`evalCost`), OUTPUT-DRIFT (`evalDrift`) raise Alerts; **OUTPUT-CHECK** is the eighth: evaluated at write time in T_result, raises no Alert, status reflects source readability (see the S5 section above).

**Visibility tests added (three, and no more).** In `V-02.visibility`: (1) an owner not assigned to a use case cannot see another use case's requests in `/requests`; (2) the same for `/outbox`; (3) a Security Owner assigned to a use case sees only that use case (the seeded one the first, a new one the second). They establish those assertions only; the broader statements of the review (every role, every route) are not claimed.

**Targeted verification of the repair, one command at a time (retained logs in `.local/logs/`).**
| Run | Log | Result |
| --- | --- | --- |
| `M-05.usage-starts` BEFORE the repair (3 characterization tests) | `s5r-red.txt` | 3 failed, for the reasons above |
| `M-05.usage-starts` | `s5r-m05.txt` | 15 passed |
| `M-01.monitoring`, `M-02.ordering`, `M-04.drafts-and-usage` | `s5r-m01.txt`, `s5r-m02.txt`, `s5r-m04.txt` | 10, 8, 10 passed |
| `migrations.updown` (0001 to 0009, disposable DB; 0009 test added) | `s5r-updown.txt` | 10 passed |
| `V-02.visibility` (the test; 3 added), `V-03.output-surfaces` | `s5r-v02vis.txt`, `s5r-v03.txt` | 9 passed, 4 passed |
| Regression group 1: `C-01`, `C-03`, `C-04`, `C-05`, `C-09`, `H-03`, `S-01`, `K-01`, `K-02`, `K-03` | `s5r-reg-local.txt` | 115 passed, **1 failed (`C-03`)**, the behavior change above |
| `C-03.serialization` after the test change | `s5r-c03.txt` | 12 passed |
| Regression group 2: `H-15`, `H-02`, `H-09`, `H-outbox.registry`, `integration-registration`, `C-04` (rerun after `barrier.ts` changed), `H-16`, `sweeper` | `s5r-reg-hosted.txt` | 86 passed in 8 files |
| Server unit config (includes the import-boundary tests) | `s5r-unit.txt` | 156 passed |
| `e2e/s5-monitoring.spec.ts` | `s5r-e2e-monitoring.txt` | 1 passed |
| `lint`, `typecheck` (all workspaces), `check:secrets` (301 files), `check:test-code`, `check:mcp-deps`, `lint:selftest` | `s5r-static.txt` | all exit 0 |

**Counting correction (second repair round; retained logs `s5r2-*.txt`).** Fallback now excludes LOCAL rows of non-LOCAL_WRITE requests; three tests added to `M-05`.
| Run | Log | Result |
| --- | --- | --- |
| `M-05`, the new hosted-revalidation test with the exclusion temporarily removed (restored immediately) | `s5r2-red-exclusion.txt` | failed: one fact where none is correct |
| `M-05.usage-starts` | `s5r2-m05.txt` | 18 passed |
| `M-01`, `M-02` | `s5r2-m01-m02.txt` | 18 passed |
| `M-04`, `C-03` | `s5r2-m04-c03.txt` | 22 passed |
| Hosted regression group (`H-15`, `H-02`, `H-09`, `H-outbox.registry`, `integration-registration`, `C-04`, `H-16`, `sweeper`) | `s5r2-reg-hosted.txt` | 86 passed in 8 files |
| Static checks | `s5r2-static.txt` | all exit 0 |
Not rerun in this round: `V-03`, the server unit config, `migrations.updown`, `V-02.visibility`, the local-execute regression group (`C-01`, `C-04`, `C-05`, `C-09`, `H-03`, `S-01`, `K-01`, `K-02`, `K-03`), the browser specs, `ci:local` and every other DB file; their last results are those of the first repair round, which predates this one-query change.

The pinning tests: a hosted revalidation failure produces no fact (`M-05`); a committed hosted reservation is one fact, including a later unknown outcome (`M-05`); a committed local start with a later suspension is one fact (`C-03`, new test); a transient local failure and its retry are two facts, and a replay, status read or terminal row adds none (`M-05`, first round); a legacy local row of a LOCAL_WRITE request is still counted once (`M-05`).
The runs are on the working tree before the repair commits; the association with commits is by timestamp. **Not rerun:** `ci:local`, all other DB files (including `I-0x`, `expiry*`, `export.contract`, `H-release*`, `H-timeout`, `tier-guidance`, `restart.regression`), the other browser specs (including `s2-refund` and `s4-outbox`, which run the execute path in a browser), repeated runs and mutation campaigns. The final-candidate full regression gate is preserved.

**Manual checks.** The checklist was then run as an agent-driven keyboard-only session; see the last section. Result: one FAIL (skip link is not the first Tab stop after a fresh load), two items NOT RUN (`summary` controls do not exist; single-option selects), and screen reader, zoom and reflow, reduced-motion toggle, a second browser and a person's own pass remain NOT RUN. Checkpoint 26 stays unchecked.

## Checkpoint 26 manual checklist session (keyboard only; one item FAILED on the first run, corrected and rechecked below)
**What this is, and is not.** An instrumented session run by the agent in real Chromium (1280x720) against the e2e stack (`pgg_e2e`, fake provider), driven with keyboard input only (Tab, Enter, typing; no mouse and no locator clicks), recording what it observed at every Tab stop, plus five screenshots the agent looked at. It is **not a review by a person**, **not a screen-reader review**, and not a perception test of the colours. The session script and diagnostics are kept untracked in `.local/manual/` (`manual-checklist.spec.ts.txt`, `diag.spec.ts.txt`, `checklist.json`, screenshots, two downloaded evidence bundles). Logs: `.local/logs/s5m-checklist-final.txt` (the run reported here), `s5m-checklist-run1.txt` to `run3.txt` (earlier runs), `s5m-diag.txt` and `s5m-diag2.txt`.
**Instrument faults found and fixed first (not application defects):** the focus-ring contrast was measured against the button's own fill instead of the surface the outline sits on; arrow keys do not change a native `select` in headless Chromium on macOS (type-ahead does); several steps raced the page load; a step re-navigated to the page it was already on. Runs 1 and 2 are retained as they were.

| # | Item | Result | Observation |
| --- | --- | --- | --- |
| 1a | Workflow: view an Agent | **PASS** | Dashboard, Tab to the agent link, Enter: focus on H1 "Coven registry (Agent detail)"; sections "Circle of reach (Scope)", High-impact actions, Recent actions, Active alerts, Integrations; Tab to the use case link, Enter: focus on H1 "Use case detail". |
| 1b | Workflow: review and decide an Approval Task as someone other than the requester | **PASS** | `demo-requester` asked for a refund by typing (TCK-1088); `demo-business-owner` (a different person, own session) reached "Threshold (Approval queue)" and the task; Tab to its "Approve", Enter: "Decision recorded". Refund rows unchanged until the requester's agent ran, then exactly +1. |
| 1c | Workflow: audit trail through audit search | **PASS** | "Black ledger (Audit search)": typed Action `EXECUTION_COMMITTED`, Decision ALLOW (type-ahead), Search with Enter: "1 matching events you may see", 1 event listed. |
| 1d | Workflow: export an Evidence Bundle | **PASS** | As `demo-auditor`: Requests, Tab to the row's Timeline, Enter (focus on H1 "Black ledger (Audit timeline)"), Tab to "Export evidence bundle", Enter: downloaded `evidence-bundle-<id>.json` (valid JSON; keys schema_version, label, generated_at, generated_by, request, digest, policy_version, initial_decision), page says "Exported (evidence-bundle/1)". |
| 2a | Every control reachable by Tab | **PASS** | 16 sweeps (sign-in, Demo console, the 8 main views, Agent detail, Use case detail, Approval queue with a pending task, Audit search with results, Audit timeline with export, Monitoring with Alerts): every visible, enabled focusable element was reached by Tab; none was left out (the sign-in sweep is also flagged only for its missing skip link). |
| 2b | Visible focus indicator on every stop | **PASS** | Every Tab stop on those 16 pages has a 3 px outline, minimum ratio 7.88:1 against its surface, and was inside the viewport when focused. (Measured values, plus the screenshots.) |
| 2c | Operable by keyboard: text and number inputs, select, textarea | **PASS** | Text, password and number inputs accepted typing (number inputs also stepped with ArrowUp). Native `select`: Decision, Set status and others changed with type-ahead. `textarea`: "Prohibited phrases" and "Governance document (JSON)" accepted typing. Observation: ArrowDown alone did not change a select in this browser. |
| 2d | Operable: `summary` controls | **NOT RUN** | The application contains no `<details>` or `<summary>` element (grep of `apps/web/src`), so there was nothing to operate. |
| 2e | Operable: selects with a single option (4 on Governance) | **NOT RUN** | Focus, ring and reach were checked; changing the value cannot be tested with one option. |
| 2f | Focus moves to the new page heading after route navigation | **PASS** | Enter on each of the 8 main navigation links (and on the agent, use case and timeline links) moved focus to the new H1 every time. |
| 2g | "Skip to content" is the first Tab stop | **FAIL on the first session; PASS after the correction (see the recheck below)** | The link is named "Skip to main content". When focused it is visible and ringed (PASS). But after a fresh page load, on 13 of the 15 loads of pages that have the link, focus was already on the page's H1 (set by the page about 100 ms after load, with no key pressed), so the first Tab went to the first control in the page, not the skip link; 2 of the 15 passed (a race: Approval queue with a pending task, Audit timeline). The sign-in page has no skip link at all (3 controls, no navigation); that is the 14th failing sweep. |
| 3a | Dark mode is the default | **PASS** | Background rgb(15, 20, 25), text rgb(230, 237, 243), 15.67:1, `color-scheme: dark`, identical with the OS preferring light, dark or no preference (screenshot `dark-default-with-light-os.png`). |
| 3b | Every themed heading is paired with its plain term | **PASS** | Observed headings: "Watchtower (Monitoring)", "Coven registry (Agent detail)", "Circle of reach (Scope)", "Threshold (Approval queue)", "Black ledger (Audit search)", "Black ledger (Audit timeline)". |
| 3c | No gore, flashing, sound or game mechanics; no decorative fonts | **PASS** (bounded) | Visible text of 15 pages searched for points, scores, rewards, achievements, streaks, XP, leaderboards, level-ups, unlocks and gore words: none. No `audio`, `video`, `embed`, `object`, `iframe`, `canvas` or `img` element; 0 CSS keyframes; 0 animating or transitioning elements; fonts are the system UI stack. Flashing was not watched in motion; it is excluded by the absence of any animation. The five screenshots viewed (sign-in, Agent detail, Approval task, bottoms of Dashboard and Monitoring) show a plain dark interface with one blue accent. |
| 3d | Every status and severity has a text label | **PASS** (not exhaustive) | Alert cards carry the words HIGH and WARNING and a status word; the approval task reads "Business Owner · HIGH risk"; Requests rows read "Allowed and completed". Not every status the product can show was on screen. |
| 4 | Screen reader, zoom and reflow, reduced-motion toggle, a second browser, a person performing this checklist | **NOT RUN** | None was done. |

Side effects: forms were typed into but never submitted (the Monitoring configuration is still version 1 in the disposable e2e database); the refund and the approval in 1b are real rows in that database.

**The failure, exactly.** `apps/web/src/App.tsx`: the route-focus effect (`firstRoute` guard) is meant to skip the initial load. It does not: on a fresh load `/api/v1/session` and the view's own requests are each fetched twice (75 ms and 78 ms), and one `focus()` on the H1 comes from the shell effect at about 111 ms (`s5m-diag2.txt`). The cause of the double run is not established. Result: keyboard users who load or reload a page start inside the content and skip the skip link and the navigation. **Smallest focused correction (proposed here; approved and applied afterwards, see "Recheck after the correction" below):** replace the "first run" guard with a ref holding the previous route key and focus the heading only when `route + query` differs from it (so a repeated or initial run never moves focus); and either add the skip link and a `main` landmark to the sign-in page or record it as not applicable (one form, no navigation). A regression assertion would be added to `U-01` (first Tab after a settled load is the skip link). The existing `U-01` passes because it presses Tab before the stray focus happens.

### Recheck after the correction (skip link as the first Tab stop)
**Correction applied (approved).** `apps/web/src/App.tsx`: the route-focus effect no longer uses a "first run" guard. A ref holds the previous route key (`route?query`); the heading is focused only when the key differs from it. The first route after a load or a sign-in, and any repeated run of the effect, leave focus alone. Nothing else about the focus behavior, the title, the headings, the theme or the layout changed. **Sign-in page decision:** recorded as NOT APPLICABLE for the skip link. It already has a `main` landmark, one form of three controls, and no header or navigation to bypass (WCAG 2.4.1 has nothing to skip there), and the skip link in this app exists only in the shell that has a header and navigation; adding one would add a control with no purpose. `U-01` now asserts that the sign-in page's first Tab stop is the Username field.
**Test.** New `U-01` test "after a SETTLED fresh load ...": for 9 routes it hard-loads the route, waits for the network to settle plus 500 ms, asserts that focus is still at the document start, and that the first Tab stop is "Skip to main content" with a visible ring; then a keyboard navigation inside the app must still move focus to the new heading. It FAILED against the previous `App.tsx` (`s5m2-red.txt`, "focus must still be at the document start on #/") and passes now. Whole `U-01` spec: 8 passed (`s5m2-u01.txt`).
**Manual recheck of that one item** (the same session script, the same 16 pages, one second after a fresh load, then Tab; `s5m2-checklist-recheck.txt`):
| Page | Result | Observation |
| --- | --- | --- |
| Demo console, Dashboard, Approvals, Requests, Audit search, Monitoring, Outbox, Governance, Limitations | **PASS** (9) | the first Tab focused "Skip to main content"; no focus had been moved before the key press |
| Agent detail, Use case detail | **PASS** (2) | same |
| Approval queue with a pending task, Audit search with results, Audit timeline with the export control, Monitoring with Alerts and the configuration form | **PASS** (4) | same |
| Sign-in page | **NOT APPLICABLE** (the session script still prints FAIL because the link is absent by design) | the first Tab went to "Username"; asserted by `U-01` |
All 15 pages that have the link pass (13 of them failed before). The same run re-observed, as a guard that nothing else moved: focus to the heading after navigation on 8 of 8 main links; every control reached with a visible ring on 15 of 15 pages that have the link; the four keyboard workflows (7 workflow steps) passed again. Those re-observations are in the retained log but are not offered as the re-verification of the other items.
**Item 2g in the table above is therefore PASS after the correction** (it was FAIL when first run; the first run's log is `s5m-checklist-final.txt`).
**Static checks after the correction** (`s5m2-static.txt`): `lint`, `typecheck`, `check:secrets` (301 files), `check:test-code`, `check:mcp-deps`, `lint:selftest`: all exit 0. **Not rerun:** the web unit tests, the other browser specs, every DB file, `ci:local`.

## S6: operations, reset, performance and submission documentation (tasks 27 to 30; checkpoint 31 awaiting review)

**Scope and order** (as approved at the S6 preflight; the decisions are recorded in `design.md`, "S6 amendments", and `tasks.md`): migration 0010 and narrow grants; the admission function and heartbeat writer; the maintenance behavior and banner; the mapping-failure tests; the reset and maintenance command line; the performance harness; the Dockerfile, `.dockerignore` and runbook; the submission documents and `docs:check`; a small maintenance-banner browser test. Local commits, in order: `69330d0` (decisions, `ORIGINALITY.md`), `6d3acf5` and `959a23a` (27.1), `58626ab` (27.3, A-03), `cbebccf` and `0243712` (27.2), `03a3999` (28), `871d3a1` (29), `ec28cc9` (30), `05ad419` (browser test). Nothing was pushed or synced.

**What was not done, by instruction:** no `pgg_dev` change (read-only check at the end: databases `pgg_dev, pgg_e2e, pgg_test, postgres`; `pgg_dev` migrations `0001` to `0004`; no `process_heartbeats` table), no Docker build or run, no performance run, no provider call, no push, no publishing, no provisioning, no `LICENSE`, no teardown outside `pgg_reset_check`, no `ci:local`, no all-DB or all-e2e run, no mutation campaign.

### Behavior, in the order of the plan

- **0010 and admission.** `process_heartbeats` (server only), operator SELECT on the tables Quiescence and the export read (column lists for requests and approvals: no Material Parameters, digests or requester references), `system_state` updatable by the operator only in `mode`, `reset_phase`, `entered_by`. `admission(mode, operation)` in `@pgg/core` is the one place that says what MAINTENANCE allows. Written test first against the existing call sites: 3 of 13 admission tests were red (alert status change, evidence export, credential commands) before they were fixed.
- **Heartbeats.** The server writes a row every 5 s; a row older than 20 s is a stopped process; startup takes an advisory lock (key 5202), removes stale rows and refuses when another live server exists unless the mode is MAINTENANCE. A clean stop removes the row. The agent holds no database access and writes none.
- **A-03.** `settle()` in `intake.ts`: a non-commit-phase failure at the mapping step (the insert, or the lookup after a conflict) is a Response-Only 503 `mapping_storage_unavailable`. `LOCK_TIMEOUT` there is still 409 `ACTION_IN_PROGRESS`; a failure in the COMMIT phase is still reconciled. One of the six tests first expected 504 for a lost commit; the existing reconciler finds the durable attempt row and answers 200 with status only, which is the correct, already-tested behavior (K-02), so the expectation was corrected, not the code.
- **Reset and maintenance commands.** See `docs/RESET.md` for the operator view. Every transition is a governance transaction (exclusive L1) that also writes its audit event; Quiescence is mode MAINTENANCE, no server heartbeat newer than 20 s and no dispatch lease with `released_at` null. Teardown re-verifies in the owner transaction that drops the schema.
- **Timing.** `PGG_TIMING_LOG` appends `{ts, name, ms}` for `evaluate` and `intake_tx` only.
- **Documents.** README, `DEMO.md`, `RESET.md`, `DEMO_DATA.md`, `DEPLOY.md`, `EVALUATION.md`, generated `THIRD_PARTY_NOTICES.md`, `docs:check`.

### Deviations from the design (items 1 to 6 approved by the owner on checkpoint 31 preparation; the rest recorded)

1. **The command line marks no request OUTCOME_UNKNOWN** (design 8.3 condition 2 had it do so). The operator role stays read-only on requests, attempts and leases. A stale lease is cleared by restarting the server in MAINTENANCE (its dispatch sweeper runs) and stopping it again. Consequence: a drain can time out on a lease only a running server can clear.
2. **The reset export is a redacted summary (`reset-export/1`), not evidence bundles.** `buildEvidenceBundle` reads `model_outputs`, which the operator must never read.
3. **Decisions 7 and 10 were read together:** `issue-integration-key`, `mcp-token issue` and `mcp-token revoke` are refused in MAINTENANCE; `mcp-token list` (read-only) and `revoke-integration-key` (a protective action decision 10 does not name) are allowed. **Approved.**
4. **The expiry sweeper stays stopped in MAINTENANCE, a deliberate safety choice and not a requirement conflict** (R29.22 lists what is permitted and does not require the sweeper; design 8.6 had it running until Quiescence), because expiry changes governed state. **Approved.** The dispatch sweeper and hosted result recording continue.
5. **`autocannon` was not added.** `scripts/perf-lib.ts` is a small, open-loop, dependency-free generator (node `http`, keep-alive per agent, fixed schedule). It avoids a new dependency and its transitive tree; the task text named autocannon. Approved only if it demonstrably measures p50, p95 and p99 under the specified load: see "Checkpoint 31 preparation" below.
6. **After teardown an old requester reference is unknown, not a generation mismatch** (P-06; **approved**): the table that stored it is gone. A lookup with it answers 401, an intake with it is recorded INCOMPLETE and evaluated for nothing, and creates no idempotency mapping. `ENVIRONMENT_GENERATION_MISMATCH` applies to a generation supplied in a request body. Old sessions no longer exist (401).
7. **The banner can be stale for a person who stays signed in:** it appears at once when an action is refused or the page loads, and goes away on the next load or sign-in after maintenance ends, not on its own.
8. **Teardown re-seeds the legacy integration (EX-1).** A reset does not resolve EX-1, the new environment has it again, and **EX-1 remains a final-submission blocker** (approved).
9. **The seed file's own `label` field still reads "slice S2 subset"** (stored configuration data). Editing it would change the recorded configuration digest, so it is **recorded as a known cosmetic limitation** and left alone.
10. **`.kiroignore` is absent.** Only the working notes (section 10.4 here, and `requirements-original.md`) mention it; no requirement asks for it, so it was not created. `.gitignore` and `.dockerignore` carry the exports patterns.
11. **Third-party notices** now carry, per package, the version, license, copyright holder, license text (or an upstream pointer) and source (see "Checkpoint 31 preparation"). `LICENSE` does not exist (D-LIC).

### Verification

All runs were targeted and one vitest command at a time. Logs are `.local/logs/s6-*.txt` (git-ignored: **session-only** evidence). The committed tests and documents are the retained evidence.

| Check | Result |
|---|---|
| New S6 DB tests together: admission, heartbeat, A-03, O-01, O-02 export, O-02 command line, P-06, H-07, perf.load | 9 files, 52 passed (`s6-final-new.txt`) |
| Regression batch A: C-01, C-03, C-04, C-05, N-01, I-01.suspension, I-02, I-03, sweeper, H-release, H-release.integration | 11 files, 160 passed (`s6-final-reg-a.txt`) |
| Regression batch B: H-15, H-16, M-02, M-03, Q-02, export.contract, integration-registration, T-01, T-02, db.roles, operator.seed, O-03, migrations.updown | 13 files, 115 passed (`s6-final-reg-b.txt`) |
| Unit tests, all workspaces (`npm test`) | core 130, agent 88, mcp 26, server 204, web 24: all passed (`s6-static-all.txt`) |
| `lint`, `typecheck`, `check:secrets` (337 files), `check:mcp-deps`, `check:test-code`, `lint:selftest`, their selftests, `docs:check` and its selftest, `perf -- --dry-run`, `notices -- --check` | all exit 0 |
| Browser: `U-01.a11y` | 8 passed (`s6-e2e-u01.txt`) |
| Browser: new `s6-maintenance` | 1 passed (`s6-e2e-maintenance.txt`) |
| Browser: `s5-monitoring` (the alert-status route gained a refusal) | 1 passed (`s6-e2e-s5mon.txt`) |

**Flakes and incidents.** (a) In an earlier batch `integration-registration` "a lost issuance response" timed out at 30 s under load; alone it passed 22 of 22, and it passed in the final batch. Treated as a load flake, not investigated further. (b) A shell hang during the S6 work left a vitest run alive while a second one started; both used the disposable `pgg_reset_check`, and one dropped it under the other, which produced a "database does not exist" failure in the mixed log. The stray process was stopped and the file was rerun alone: 5 of 5 passed. Nothing outside `pgg_reset_check` was involved.

**Not exercised by anything in S6:** a real reset on a deployed host, the container image, the performance numbers, the `docs:check --final` path with a real `LICENSE`, and a clean-clone run of the README demo.

### Checkpoint 31 preparation (after the owner's review of the S6 report; no post-S6 work)

**Approved by the owner:** deviations 1 to 6 above (maintenance CLI permissions; stale leases cleared by a server restarted in MAINTENANCE; the redacted reset export, which must not read model outputs, credentials, tokens or raw parameters; the stopped expiry sweeper as a deliberate safety choice; P-06 as precisely documented; EX-1 unresolved by teardown).

**A. Performance harness fidelity.** Inspected `scripts/perf-lib.ts`, `perf.ts` and the server timings:
- *p50, p95, p99:* yes. `summarize` (nearest rank on every sample, not a histogram estimate) feeds the client-observed latency overall and per request kind, the server-side `evaluate` and `intake_tx` timings, and the page loads; `printReport` and the results JSON carry p50, p95, p99, min, max, mean and count.
- *Comparable measurement:* the latency is send-to-end-of-response over loopback, the definition autocannon uses, from exact per-request samples. The generator is open loop (a fixed schedule, so a slow server shows as latency, not as a lower rate), and it records how late each send was (`maxLagMs`). It was **not cross-checked against autocannon**, which is not installed. It was checked against a known answer instead: `perf-fidelity.test.ts` points it at a local stub whose response time for the n-th request is known (10 to 105 ms in twenty equal steps, so the true p50, p95 and p99 are 55, 100 and 105 ms) and asserts the shape (5 agents, an equal share each, 10 requests a second, a mean inter-arrival of 100 ms, no schedule lag over 100 ms) and the percentiles (never below the known value, at most 25 ms above it). **It found one thing:** without a warm-up the very first request of a new process costs about 47 ms extra (JIT and first use), which made p99 of a 60-request run read 168 ms. `npm run perf` already discards a 2-second warm-up; the test now does the same. After that the extra on every other request was 2 to 7 ms. Result: passes at 6 seconds (in the suite) and at the full documented 5 agents, 10 requests a second, 60 seconds (once, `PERF_FIDELITY_SECONDS=60`, `s6-fid-60s.txt`). The stub is not the system under test, so this is **not a performance measurement of PurposeGovGate**.
- *Server-side timings:* yes. `PGG_TIMING_LOG` receives `evaluate` and `intake_tx` (and nothing else); `perf.load.test.ts` shows one line of each per request against a real Gateway, and the results file reports their p50, p95 and p99 separately from the client's.
- *Real run:* still manual, still not performed, and it uses only the disposable `pgg_perf` (the name is a constant that `.env`'s `PGG_DB_NAME` cannot change; the dry run proves it with the development name in the environment and a closed database port).
- *Autocannon:* no installation is needed on these findings, so none was made. If a cross-check against autocannon is wanted later, the smallest correction is a dev dependency and a second run of the same schedule, not a replacement.

**B. Third-party notices.** `docs/THIRD_PARTY_NOTICES.md` now lists, in separate runtime (174) and development (190) sections, each package's name, version, SPDX license, copyright holder, license text and upstream pointer, with 41 license texts in an appendix. The copyright lines, texts and repositories come from the installed packages (`npm run notices -- --collect`, data committed as `scripts/notices-data.json`, so the document does not depend on the machine that renders it). Where a package states no copyright line the row names the author, contributor or maintainer from package.json and says so; where it names nobody it says so (6 packages, 1 of them runtime: `@isaacs/nonrecursive-glob-match`, BlueOak-1.0.0, which ships a license file with no holder). 13 packages ship no license file (the declared license and its standard text are shown). Vite's and Vitest's license files are aggregates of what they bundle and are pointed to. 56 optional platform builds (esbuild, rolldown, lightningcss and similar) were not installed on the machine that collected the data; they are pointed to upstream and are the one place a copyright holder and text are not reproduced. NOTICE files (three Apache-2.0 Playwright packages, development only) are marked and not reproduced. `docs:check` now also fails when the data does not cover the lock file, holds a package the lock no longer has, or the document differs from what the data renders. `LICENSE` was not created.

**C. Documentation accuracy.** The seed label stays as it is and is recorded as a known cosmetic limitation (README, `DEMO_DATA.md`, here). `.kiroignore` was not created and is recorded as absent.

**D. Evidence bookkeeping.**
- *Retained (committed): the tests and the documents.* The test files named in the S6 sections of `tasks.md` and the table above, `perf-fidelity.test.ts`, the notices tests in `docs-check.test.ts`, the generated notices and their data, and every document of this repository.
- *Session-only (git-ignored, not retained in Git):* `.local/logs/s6-*.txt`, including `s6-final-new.txt`, `s6-final-reg-a.txt`, `s6-final-reg-b.txt`, `s6-static-all.txt`, `s6-e2e-*.txt`, `s6-fid-6s.txt` and `s6-fid-60s.txt`.
- *Tests intentionally not rerun:* `ci:local`, the full DB suite (about 35 DB files not in the S6 targeted lists), the full e2e suite (only `U-01`, `s5-monitoring` and the new `s6-maintenance` ran), mutation campaigns, repeated full runs. After the final documentation changes only the unit tests, lint, typecheck and the static checks were rerun; the DB and browser results above are from before them and no code under `apps/server/src` changed after.
- *NOT RUN:* the real performance run, the Docker build and run, the remote GitHub Actions run (V-02, the exception), a clean-clone run of the README demo, a person's accessibility pass (screen reader, zoom and reflow, reduced-motion toggle, second browser, theme-restraint review), a reset of any database other than `pgg_reset_check`, and `docs:check --final` against a real `LICENSE`.

## EX-1 resolution (owner-approved option b; after checkpoint 31; before the final-candidate gate)

**Decision (owner):** register the seeded integration explicitly with complete metadata as a labelled demonstration fixture: name "HR Records Demo Integration" (**corrected afterwards, see "Name correction" below**), vendor "PurposeGovGate Demo", version `1.0.0-demo`, owner `demo-business-owner`, status ACTIVE, description "Seeded demonstration integration for the PurposeGovGate demo environment." (also corrected below); create a separate vendor row if the schema needs one; keep the environment-key hashing as the bootstrap mechanism; no new operator-issuance workflow; resolve EX-1 only if the seed genuinely records owner and version and the tests pass; no claim from a reset alone.

**Changed:** `packages/core/src/seed-schema.ts` (an integration now requires `vendor_id`, `version` and `owner`; an unknown vendor and a non-human owner are rejected), `apps/server/src/seed.ts` (writes `version`, `owner_account_id`, `vendor_id`), `config/governance.seed.json` (a new vendor `...0b2` "PurposeGovGate Demo", owned by `demo-business-owner`, described as a seeded demonstration vendor; the integration `...0e1` keeps its id and key path and gets the values above). Nothing else in the seed changed, including the stale `label` (recorded earlier as a cosmetic limitation). Seed SHA-256, which `config_versions.document_sha256` records at seed time (nothing is committed that holds an expected value): `f52720faa30a26973693b28b05c6ee76debe6a8a24ee134b00fe1569c4153ca0` before, `d9ed48b73a76d085d2c9ca325d5aa6c367dda5824079bf6d825f6c5157475f10` after. The governance document gains the second vendor (vendors are part of it; integrations are not).

**What this does and does not establish.** The row now records version, vendor and owner, so R2.3's data and R2.7 are met for it and the data-derived exception notice is no longer derived (`legacyIntegrationExists` looks for an operator-seeded row without them). **R2.8 (assets enter only through explicit registration by an authenticated user) is met only under the owner-approved demonstration-fixture policy**: the seed is the bootstrap path for every synthetic demonstration asset, no authenticated person registered this row, and `registered_by` is deliberately left empty so the row never claims otherwise (the views still say "Created by the operator seed; no registration record"). Setting `registered_by` to an account would have made the database enforce completeness but would have recorded a registration nobody performed. The vendor and integration values are demonstration values, not production facts.

**`pgg_dev` was not touched** and still holds the old row (no version, no owner) until the owner approves a reset and seed of it.

**Tests (targeted; one vitest command at a time; logs `.local/logs/ex1-*.txt`, session-only):** core 138 passed (8 new seed-schema tests); DB batch 1 (operator.seed, integration-registration, config.apply, config.removal, A-02, G-01, rule-id-reserve, tier-guidance, I-01 x2, V-02.visibility, T-01, db.roles) 143 passed and 2 failed, both test faults corrected (the new operator.seed test did not restrict itself to the seeded row, and the config.removal vendors case read the first of what are now two vendors); those two files rerun 26 passed; batch 2 (N-01, admission, M-01, M-03, S-01, O-03, V-03, C-04, I-03, export.contract) 113 passed; batch 3 (O-01, O-02 x2, P-06, H-07, perf.load, migrations.updown, integration-registration, operator.seed) 69 passed; unit tests in every workspace passed; lint and typecheck clean; e2e `s5-views`, `s3-governance` and `U-01` 18 passed. Not run: `ci:local`, the rest of the DB and e2e suites, mutation campaigns.

### Name correction (before the final-candidate gate)

The name "HR Records Demo Integration" was inaccurate: the integration serves the support and refund agent and has no HR access. The owner corrected it. **Name:** "Support & Refund Demo Integration". **Description:** "Seeded demonstration integration for the support and refund agent in the PurposeGovGate demo environment." Vendor (PurposeGovGate Demo), version (`1.0.0-demo`), owner (`demo-business-owner`), status (ACTIVE), the id, the key path and `registered_by` (empty) are unchanged. Only the seed, the tests that assert those two strings and the documents that repeat them changed; no other seed data, configuration, governance semantics, monitoring or UI. The seed SHA-256, which `config_versions.document_sha256` records at seed time, is now `596d79056e353ec534a9ec45875f10b2d5511a64bdeade2108547aa84cf14def` (it was `d9ed48b7…f10` after the first EX-1 commit and `f52720fa…ca0` before it). The EX-1 analysis above stands: version, vendor and owner are recorded; R2.8 is met only under the approved demonstration-fixture policy; `pgg_dev` was not touched.

## Final-candidate local release gate (three attempts; the third passed)

**What this is.** The local regression gate of the final candidate: one `npm run ci:local` (`scripts/ci-local.sh`, which stops at the first failing step). In order: `check:secrets`, `check:mcp-deps`, `check:test-code`, `docs:check`, each with its selftest; `perf -- --dry-run`; `lint` and `lint:selftest`; `typecheck`; `npm test` (core, agent, mcp, server unit, web); `test:db` (every DB file against the disposable `pgg_test`); `build` (typecheck and the Vite build); `test:e2e` (every browser spec against the disposable `pgg_e2e`). Each attempt ran in the background and was polled, with nothing else on the cluster, and with a read-only `pgg_dev` baseline check before and after.

| Attempt | Commit | Log (session-only) | Wall time | Outcome |
|---|---|---|---|---|
| 1 | `5471cdf` | `.local/logs/final-gate.txt` | about 19 min | **failed** at `test:db` (2 files: `V-02.visibility`, `operator.seed`); `build` and `test:e2e` not reached |
| 2 | `90d7774` | `.local/logs/final-gate-2.txt` | about 17 min | **failed** at `test:e2e`: 2 of 34; every earlier step, including `test:db` (68 files, 625 tests) and `build`, passed |
| 3 | `18e2a35` | `.local/logs/final-gate-3.txt` | about 9 min 47 s (08:29:11Z to 08:38:58Z, 2026-11-16) | **passed**, every step, no error in the log |

**Attempt 1: both causes were test defects, not product defects.**
- `V-02.visibility`: its `pageAll` helper paged the audit search 7 events at a time with a fixed stop at 200 pages, which is 1400 events; the full suite leaves 2586 events in the shared `pgg_test`. Fixed in `90d7774` by deriving the page limit from the first response (`ceil(total / pageSize) + 2`); every assertion is unchanged, so lost or repeated events still fail.
- `operator.seed` (the new EX-1 test): it counted incomplete integrations over the whole shared table, but other test files add integrations without metadata on purpose (N-01, P-03). The whole-table claims moved to `EX-1.seeded-environment.test.ts`, which runs on a fresh `pgg_reset_check` and has a positive control (an operator-seeded integration without metadata makes the notice appear). The seeded-row assertion for `…0e1` stayed.

**Attempt 2: both causes were order dependencies of browser specs that had only ever run alone.**
- `s5-monitoring`: it expected exactly "Observed 3". In a full run `s1-flow` had already caused HR denials for the same agent inside the 10-minute window, so the monitor correctly recorded 5. Fixed in `383c249`: the card's observed value must equal `alerts.observed_value` in `pgg_e2e` and be at least the threshold of 3.
- `U-01` refund journey: it used ticket TCK-1077, which `s2-refund` had left pending for the same requester, so the agent correctly asked which refund was meant. Fixed in `383c249` with its own ticket, TCK-1099.
- **Found while verifying those two** by running the pairs in order: the U-01 outbox journey pressed Tab to the Nth Approve stop of the whole queue and approved a pending refund when earlier specs had left some. Fixed in `18e2a35`: Tab until the focus is the Approve button of the publish task itself.
- All corrections are test-only (no agent, product, seed, migration or dependency change). The paired-order runs after each correction passed (`s2-refund` then `U-01`: 11 of 11; `s1-flow` then `s5-monitoring`: 6 of 6, the monitor recording 4 against 4 denials).

**Attempt 3 (the clean final invocation, on a clean tree at `18e2a35`):** secrets (342 files), dependency-boundary, test-code, docs and their selftests, the performance dry run, lint and its selftest, typecheck: passed; unit tests core 138, agent 88, mcp 26, server 216, web 24: passed; `test:db` 68 files and 625 tests (378 s): passed; `build`: passed; `test:e2e` 34 of 34: passed.

**`pgg_dev`:** the read-only baseline (databases `pgg_dev, pgg_e2e, pgg_test, postgres`; `pgg_dev` migrations 0001 to 0004; no `process_heartbeats` table) was identical before and after every attempt. Migrations 0005 to 0010 and the seed remain unapplied to `pgg_dev`, pending separate approval; `pgg_dev` therefore still holds the older seeded integration row without a version or owner.

**Retained versus session-only evidence.**
- *Retained (committed):* the test and spec corrections (`90d7774`, `383c249`, `18e2a35`), the EX-1 seed change and its tests (`d92bf36`, `5471cdf`), this section, and every document.
- *Session-only (git-ignored, not retained in Git):* `.local/logs/final-gate.txt`, `final-gate-2.txt`, `final-gate-3.txt`, `ex1-*.txt`, `fix-*.txt`, `fix2-*.txt`, `fix3-*.txt`, and the Playwright `test-results/` directories.
- *Superseding:* the gate above is the most recent full local run; earlier per-slice results in this file stand as recorded for their own commits.

**Not done, and not claimed:** the real performance run (`docs/EVALUATION.md` still has no measured number); a Docker build or run (V-01 now includes the image); inspection of the remote workflow (V-02, the exception, stays unverified: the repository is private and no credential was provided); a clean-clone run of the README demo; a person's accessibility pass; mutation campaigns; `docs:check --final` (it fails by design while no `LICENSE` exists, decision D-LIC). EX-1 is resolved only under the approved demonstration-fixture policy. A passing local gate says nothing about a remote runner: the remote workflow has not been inspected, and a different machine, operating system and database service can behave differently from this one.
## Push of the final candidate (one-time authorization, spent)
- Six commits were pushed from `d92bf36` through `8ba695e`: the EX-1 seed fixture and schema change, the integration name correction, the three test-only gate corrections (`90d7774`, `383c249`, `18e2a35`), and the gate-results documentation commit `8ba695e`. The gated commit is `18e2a35`; `8ba695e` adds documentation only.
- The push was a normal fast-forward: `56876f3..8ba695e main -> main`. The new `origin/main` is `8ba695e20457d626034dcedafccb110db87cdcae`, and `git ls-remote origin main` returned it after the push.
- The pre-push checks passed: remote `main` was `56876f3`, the branch was `main`, the working tree was clean, the secret check passed (342 files), and no `.env`, credential, `.local`, `node_modules`, build, test or log artifact was tracked.
- The push may have started a remote workflow. No workflow result has been inspected. **V-02 remains unverified** until an actual remote workflow result is reviewed; the push itself is not evidence that the workflow passed.
- The one-time push authorization is spent. Every later push needs a fresh explicit approval.
- Still not done: the real performance run, Docker (V-01), remote workflow review (V-02), D-LIC, and applying migrations 0005 to 0010 and the seed to `pgg_dev`.
## V-02: the remote workflow result (recorded after the second push)
**Source of the facts.** The run details below were supplied by the repository owner. The agent did not fetch or inspect the run (the repository is private and no credential was given).
**Remote CI results (GitHub Actions workflow `ci`, triggered by a push to `main`):**
| Run | Commit | Result |
|---|---|---|
| 43838227476 | `8ba695e` | **failed in `e2e`** (the `test` job, including `npm run test:db`, passed). Two problems, traced in the source and from the failure the owner described (the agent did not read the log): `e2e/support.ts` read the port and the owner password only from `.env` (port 55432 and a generated password), while CI sets `PGG_DB_PORT=5432` and a different owner password in the process environment; and the U-01 audit-search to monitoring keyboard test ran out of its 30 Tab presses, with a focus trace that began Request ID, Action, Decision, then the Timeline links (the cause of that one is not established). |
| 44544021731 | `6de50a1498cef9a0187f033740f69821a9632b51` | **success.** Workflow status completed, conclusion success. Both required jobs, `test` and `e2e`, completed with success. Run: https://github.com/Murugarajr/purposegovgate/actions/runs/44544021731 |
**What the corrected commit changed** (`6de50a1`, four e2e files only): one shared helper (`e2e/e2e-db.ts`) that takes the port and the owner password from the process environment first and `.env` second, with the host and database fixed to `127.0.0.1` and `pgg_e2e`; and, in the audit-search to monitoring test, the Decision selection by the A key with an asserted value, a wait for the `decision=ALLOW` address and for the heading focus, and an assertion that the skip link holds focus before `kbNavigate` starts tabbing. The 30-press cap and every accessibility assertion are unchanged. The docs commit `a08f476` was in the same push.
**What this does and does not show.**
- It verifies the corrected revision `6de50a1` on GitHub's runner. It closes **V-02 only**.
- It does **not** establish the cause of the earlier keyboard focus failure. The focus race was a hypothesis; the passing run shows the corrected sequence works on the runner, not why the earlier one failed.
- Before the push the same fixes were checked locally in an isolated checkout against a disposable cluster whose port and owner password differed from `.env`: the six affected e2e specs (15 tests) passed together, and the audit-search to monitoring test passed 10 of 10 with one worker. That local evidence is separate from the remote run.
- It is a remote CI result. The earlier **local** final-candidate gate (`npm run ci:local`, passed once on commit `18e2a35`, three attempts) is a different result on a different revision and is kept as recorded above. Neither stands in for the other.
- The failed run 43838227476 is kept as a fact. The workflow had failed once before it passed.
**Still open, unchanged:** V-01 (Docker build and run), the real performance run, a clean-clone run of the README demo, a person's accessibility pass, D-LIC (no `LICENSE`; `docs:check --final` fails by design), and applying migrations 0005 to 0010 and the seed to `pgg_dev`. EX-1 stays resolved only under the approved demonstration-fixture policy.
## V-01: Docker verification (one execution, passed with a documented isolation override)
**Revision and scope.** Commit `48d50229a511e255a76cba7376388d86d50dee58` (`48d5022`), exported with `git archive` into a clean temporary directory (no `.env`, no `.git`, no `node_modules`), with `npm ci` run in the export. `48d5022` was one local commit ahead of `origin/main` at `6de50a1`; it differs from `6de50a1` only in documentation files, which `.dockerignore` keeps out of the image. Check A ran the README application steps on the host (`npm run db:create`, `db:migrate`, `seed`, `dev`) with Compose providing PostgreSQL. Check B ran the deployment image (`docker build -t purposegovgate:v01-48d5022`) against a fresh, separate disposable volume, after check A's volume was removed. Both checks used a throwaway database `pgg_docker_check` inside a throwaway PostgreSQL 16.16 container. Fresh throwaway secrets were generated in the export and in `/tmp` only; the original `.env`, the original credentials, the system PostgreSQL on 5432 and the project-local cluster on 55432 were not used. `pgg_dev` was not touched.
**Compose deviation.** The README says `docker compose up -d db`. The repository `docker-compose.yml` hardcodes `POSTGRES_DB: pgg_dev` and a matching healthcheck (`-d pgg_dev`), so the command as written would have created a database named `pgg_dev` in the container. The verbatim command was not run, and the repository compose file was not changed. The invocation used was:
```
PGG_DB_PORT=55442 docker compose -p pgg-docker-check -f docker-compose.yml -f /tmp/pgg-docker-check/override.yml up -d --wait db
```
The differences from the README command are the project name (`-p pgg-docker-check`), the external override file (`-f override.yml`), the exported `PGG_DB_PORT=55442`, and `--wait`. The override, kept outside the repository, set only `POSTGRES_DB: pgg_docker_check` and the healthcheck `pg_isready -U pgg_owner -d pgg_docker_check`. The rendered configuration was checked before each `up`: project `pgg-docker-check`; database `pgg_docker_check`; exactly one port mapping, `127.0.0.1:55442 -> 5432`; volume `pgg-docker-check_pgg_db_data`; network `pgg-docker-check_default`; no `pgg_dev` and no `55432` anywhere. The repository README still says `docker compose up -d db`.
**Isolation checks before any application write.** The container's port mapping and mount, the Docker listener on 55442, the database inventory (`pgg_docker_check`, `postgres` and the two templates only), `current_database()` and the data directory `/var/lib/postgresql/data` were checked in each phase. Before each write a read-only gate printed the host, port and database each process would use, with no credential: host commands `127.0.0.1:55442/pgg_docker_check`; container commands `db:5432/pgg_docker_check` on the test network (the name `db` was also checked to resolve to the database container's address). `DATABASE_URL`, `PG*` and `PGSERVICE` were unset.
**Results.**
- Both phases applied migrations 0001 to 0010 and seeded eight accounts.
- Check A: `GET /healthz` returned `{"ok":true}`, `GET /` returned 200 with the built UI, and sign-in as `demo-requester` returned 200 and `GET /api/v1/session` returned 200 for that account. The dev log had no error while the stack was running.
- Check B: the image build exited 0; the published health check (`127.0.0.1:4400`, container port 4000) returned `{"ok":true}`; `docker exec id -u` returned 10001 (user `pgg`) for the server and the agent; both containers ran with a read-only root file system (a write to `/app` failed), all capabilities dropped, `no-new-privileges`, a `/tmp` tmpfs, and not privileged; the image holds no `.env`, `.local`, `.git`, test directory, `*.test.ts`, `.pem` or `.key` file, and its environment names and build history show no credential; `ls -a /app && ls /app/apps/server` shows no `.env`, `.local` or `test` entry.
- Production `http://` origin refusal: a one-off container with `NODE_ENV=production` and `PUBLIC_ORIGINS=http://localhost:4400` exited with code 1 and the message "server cannot start: production requires HTTPS origins in PUBLIC_ORIGINS".
- Resolved base image digests: `postgres:16` is `postgres@sha256:3950ad7c3148ca2175ef1b6c36c9efbf78957ae8fbe8b3a5d7c35af50500382f`; `node:22-bookworm-slim` is `sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee` (read from the build log; the node image is not listed by `docker images`). Neither tag is pinned to a digest in the repository. The engine was Docker Desktop 29.8.2 on `linux/amd64`; no other platform was tested.
**Not run, by design.** `db.roles` and the write-capable permission probes (so **task 2.1 stays unchecked**); the second migration and seed runs; the optional probes (the UI served from the image, a login through the image, `reset status`, the second-server refusal); image scanning; a hosting, proxy or HTTPS deployment. This closes V-01 only.
**Findings and follow-ups (none is a failed smoke check).**
- `docs/DEPLOY.md` does not list `WEB_ROOT` among the server's variables. The server serves the built UI only when `WEB_ROOT` is set (the image keeps it at `/app/apps/web/dist`), so a deployment that follows the document will answer `/healthz` but not serve the UI. The image smoke test did not exercise the UI. Follow-up: correct `DEPLOY.md`; it was not edited in this change.
- `docker-compose.yml` hardcodes `pgg_dev` for the database name and its healthcheck. Follow-up: make the name configurable; the compose file was not changed.
- Check A teardown order: the database volume was removed (`docker compose down -v`) while the host dev process was still running. The process then logged heartbeat and monitor errors. SIGTERM did not stop it (the `npm` wrappers did not pass it on); SIGINT stopped the whole process tree. Nothing was lost (the database was disposable). Future runs should verify that the host processes have exited before removing the database volume.
**Cleanup.** The test containers (`pgg-docker-check-server`, `-agent`, `-db-1`), the volume `pgg-docker-check_pgg_db_data`, the network `pgg-docker-check_default`, the image tag `purposegovgate:v01-48d5022`, the temporary directories and the temporary credential files were removed; no `pgg-docker-check` container, volume or network remained; and ports 55442, 4400, 4000 and 4100 had no listener. The system PostgreSQL on 5432 was untouched. The two pulled base images and the build cache were left in place, with no prune. The pre-existing containers and volumes matched the pre-run lists. **The pre-run and post-run network lists were not identical:** the built-in `bridge` network showed a different ID after the run (it reported a creation time of 15:44:09 UTC on 2026-11-19, about when check A began), while all five network names (`bridge`, `host`, `none`, `misoki-mcp-ac_default`, `refact_default`) were present. No command in this run removed or created `bridge`, and the cause of the ID change was not established. The run logs were temporary files and were deleted with the credential files.
**State.** V-02 stays closed on `6de50a1`. Still open: the real performance run, a clean-clone run of the README demo, a person's accessibility pass, D-LIC (no `LICENSE`; `docs:check --final` fails by design), task 2.1, and applying migrations 0005 to 0010 and the seed to `pgg_dev`.

