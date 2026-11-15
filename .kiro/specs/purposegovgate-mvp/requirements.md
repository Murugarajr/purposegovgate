# Requirements Document

## Introduction

**PurposeGovGate** is an AI and data governance application that evaluates an AI agent's requested data access or tool action before execution.

- **Product name:** PurposeGovGate
- **Descriptor:** Agent Action → Governance Gate
- **Tagline:** Let agents work. Make humans accountable for what matters.
- **Competition:** Kiroween 2026, primary category Frankenstein. PurposeGovGate is a new project created during the Kiroween 2026 submission period.

**Product vision.** PurposeGovGate is a web-based governance gate for AI agents. It ensures that a registered AI agent can access only the data and invoke only the tools explicitly approved for a narrowly defined purpose. When an agent requests a high-impact action, PurposeGovGate requires approval from a named accountable human before the action can execute. Governance happens at the moment of action: PurposeGovGate evaluates the agent identity, approved purpose, requested data, requested tool, and requested operation; applies least-privilege permissions; blocks actions outside the approved scope; requires human approval for high-impact actions; records a readable audit trail; and runs configured monitoring checks for policy violations, unusual tool use, and cost anomalies.

PurposeGovGate is not a general-purpose compliance platform. It is a focused governance gate for registered AI agents operating through its supported integration in a demonstration environment.

**Core value proposition.**

> PurposeGovGate turns an agent's intent into an accountable, least-privilege, auditable action.

> If an AI system can access sensitive data or take an action in the real world, it needs identity, permissions, logging, monitoring, and a human accountability path.

**Target users.**

- *AI platform engineer or governance engineer (primary):* builds and operates AI agents, controls which data and tools each agent can use, needs evidence that agents stayed within approved boundaries, and needs an escalation path for high-impact actions.
- *Business owner:* owns an AI use case and approves or rejects its high-impact actions.
- *Data owner:* owns a dataset, defines which agents may use it and for which purpose, and reviews access requests and policy exceptions.
- *Security or legal reviewer:* reviews high-risk use cases, policy changes, and approval exceptions.
- *Auditor or administrator:* reviews the audit trail, investigates denials, approvals, and unusual behavior, and exports evidence.

**Product principles.**

1. Fail closed when governance information is missing, invalid, expired, or untrusted.
2. Do not trust an agent-declared purpose alone; the authoritative purpose comes from the registered use case and trusted context.
3. Grant least privilege by default.
4. Require a named accountable human for high-impact actions.
5. Explain every decision.
6. Preserve audit history.
7. Use deterministic rules for governance decisions; AI may only explain or summarize.
8. Avoid unsupported compliance claims: say "allowed under configured policy," not "legally compliant."

**MVP boundaries.** The MVP supports one controlled demonstration agent (SupportRefundAgent v1.0), using synthetic data only. Its primary demonstration is the Customer Support Refund Assistant refund workflow (Requirement 23). Its secondary demonstration is approval-gated publication of a drafted customer message to a local Demonstration Outbox (Requirement 28). The following are out of scope for the MVP:

- Real payment execution.
- Real customer communication or publication.
- Production deployment execution.
- Enterprise identity-provider or single sign-on integration.
- Automatic or enterprise-wide discovery of cloud, SaaS, or other AI systems.
- Multi-tenant organization management.
- Full regulatory compliance mapping, legal advice, or legal-compliance certification.
- Autonomous remediation.
- Agent self-service permission escalation.
- Universal hallucination or drift detection.
- A universal AI safety score.
- Support for arbitrary third-party websites or unregistered tools.
- Any claim that PurposeGovGate prevents all harmful actions.

**Mandatory MVP behavior and future capabilities.** Every SHALL statement under Requirements is mandatory MVP behavior. The following are future or excluded capabilities. They are not required for the MVP, and the MVP must not claim them:

- Automated audit retention enforcement, expiry, or deletion.
- Automatic discovery of AI assets.
- Enterprise identity-provider or single sign-on integration, and multi-tenancy.
- Automatic suspension of agents or action categories, and any other automatic remediation.
- Statistical or model-based anomaly, hallucination, or drift detection.
- Audit-storage protection beyond application controls, such as write-once storage or external anchoring.
- Connectors that execute real payments, send real messages, or perform real deployments.

**Interpretation rules.**

- Risk tiers are internal governance classifications, not legal determinations.
- The asset inventory is a recorded inventory of explicitly registered assets, not the output of automatic discovery.
- Monitoring consists of the specific configured checks in Requirement 18. It detects only the patterns those checks define and does not guarantee detection.
- Audit storage is append-only under normal application controls. Neither those controls nor any hash or chain of audit records makes the log tamper-proof or permanently immutable.
- Automatic denial of an individual unauthorized request is enforcement, not remediation. Suspending an agent or action category is a human decision (Requirement 27).
- Audit retention settings are informational metadata, not an enforced capability (Requirement 29).
- Transactional atomicity covers only the System's own database. It does not extend to a hosted model provider. The System promises at most one application-initiated dispatch per request, not exactly-once provider execution, and cannot recall inputs already transmitted (Requirement 32).
- All demonstration effects are local. Refund and outbox changes are written only to local Demonstration Fixtures by the System itself (Requirement 31).

**Document conventions.** Each requirement lists the original draft items it covers under **Traceability**. The original draft is preserved at `docs/requirements-original.md`. Prefixes FR-, NFR-, AC-, and TC- refer to the IDs in that draft. RULE-nn refers to "Governance decision rules, Rule nn". PRIN-n refers to "Product principles, item n". SCOPE-n refers to "MVP scope, In scope, item n". OOS refers to "Out of scope for MVP". AMB-n refers to the ten ambiguity resolutions from the first review. DEC-n refers to the seven decisions from the second review. REV-n refers to that review's additional checks: REV-1 asset-to-use-case relationships, REV-2 recorded inventory versus discovery, REV-3 mandatory versus future capabilities, REV-4 exact monitoring checks, REV-5 no tamper-proof claim for hashed or chained logs, REV-6 unresolved implementation notes are not approved architecture. CLAR-n refers to the five clarifications from the third review: CLAR-1 agent lifecycle reason codes, CLAR-2 monitoring defaults, CLAR-3 policy applicability, CLAR-4 suspension roles, CLAR-5 evidence before reset. FIN-n refers to the final decisions from the fourth review: FIN-1 suspension invalidates approvals, FIN-2 blocked-request recovery, FIN-3 demonstration phrase list, FIN-4 reset drain safety, FIN-5 design handoff, FIN-6 behavior after an aborted reset. AR-Bn, AR-Cn, and AR-Nn refer to the blocking findings, clarifications, and design considerations of the requirements analysis review. AP-U1 to AP-U9 refer to the approved resolutions of that review's open items; AP-E8 refers to the serialization correction, AP-HOST to the hosted-call corrections, AP-MON to the monitoring corrections, and AP-IDEM to the idempotent-intake correction for same-call reconciliation. DES-D1 refers to the Material Parameters clarification made during design review; DES-M1 to the Operation Receipt decision; DES-M2 to the stored model-output retrieval decision; DES-B1 to the output-release rule that separates a confirmed authorization denial, indeterminate applicability, and infrastructure failure. Superseded and moved criteria are recorded in `docs/implementation-notes.md`, section 12. Proposed data models, API examples, repository layout, technology choices, Kiro steering and hook configurations, test plans, and project delivery checklists are in `docs/implementation-notes.md`. They are proposed design, not requirements.

## Glossary

- **System:** The PurposeGovGate application, including its Gateway, Policy Engine, approval workflow, audit store, monitoring, and user interface.
- **Gateway:** The component of the System that receives Action Requests, returns Decisions, and mediates Execution for the Supported Integration.
- **Supported Integration:** The registered, authenticated agent runtime through which the demonstration agent submits Action Requests. The System governs only actions submitted through it.
- **Agent:** A registered software principal that requests data access or tool execution through the Gateway. An Agent is never a human user.
- **Model:** A registered AI model used by a Use Case.
- **Tool:** A registered operation that an Agent may request, such as reading a ticket or requesting a refund.
- **Vendor:** A registered external or internal provider of a Model, Tool, Dataset, or Integration.
- **Dataset:** A registered, versioned collection of data with classified fields.
- **Integration:** A registered connection between the System or an Agent and another system.
- **Asset:** A registered Model, Agent, Tool, Vendor, Dataset, or Integration.
- **Use Case:** A registered business activity with an Approved Purpose, Risk Tier, linked Assets, and named Accountable Owners.
- **Approved Purpose:** The registered reason for which a Use Case's Agents may process data or invoke Tools. It is authoritative over any Declared Purpose.
- **Declared Purpose:** The purpose an Agent states in an Action Request.
- **Accountable Owner:** A named human user assigned to a Use Case as Business Owner, Data Owner, Security Owner, or Legal Owner.
- **Administrator:** An authenticated human user authorized to manage registrations, owners, and Permissions.
- **Reviewer:** An authenticated human user authorized to review risk-tier changes and to manage Alerts.
- **Auditor:** An authenticated human user authorized to view audit trails and export Evidence Bundles.
- **Risk Tier:** An internal governance classification of a Use Case: LOW, MEDIUM, HIGH, or CRITICAL. A Risk Tier is not a legal determination.
- **Permission:** An explicit, scoped authorization for an Agent to perform an operation on a Dataset or Tool, for a purpose, in an environment, within a validity window.
- **Policy:** The configured set of deterministic governance rules. Each rule has a stable rule ID, a Rule Scope, enforcement content, and documentation text.
- **Rule Scope:** The six fields that decide which requests a rule applies to: Agent, Use Case, purpose, resource, operation, and environment. In the MVP each field holds either one exact identifier or the whole-field wildcard "*".
- **Enforcement Content:** The parts of a rule that affect outcomes: its Rule Scope, effect, conditions, obligations, and approval requirements.
- **Rule Revision:** A number that increments whenever a rule's Enforcement Content changes. Edits to documentation text alone do not increment it. Any Rule Revision change, rule addition, or rule removal produces a new **Policy Version**, which identifies the whole enforced rule set.
- **Rule Applicability:** A rule applies to an Action Request when every field of its Rule Scope equals the corresponding value of the immutable Action Request and its Trusted Context, or is "*".
- **Applicable Rule Set:** For one Action Request, the rules (by rule ID and Rule Revision) that apply to it under Rule Applicability when the Policy Engine produces the Decision. The System records it with the Decision and with any Approval.
- **Applicable Policy Change:** For an Approval, any of: a change to the Enforcement Content of a rule in its Applicable Rule Set; the removal of such a rule; the addition of a rule, or a scope change to an existing rule, that makes the rule apply to the Approval's Action Request; or a change to a Permission that authorizes that Action Request. Any other Policy change, and any documentation-only edit, is an **Unrelated Policy Change**.
- **Hard Authorization Denial:** A DENY produced by any deny rule, including unregistered or inactive Agent, Agent version mismatch, inactive Use Case, suspension, unapproved purpose, missing or expired Permission, PROHIBITED field, unregistered Tool, and caller identity mismatch. No Approval can override it.
- **Requester:** The authenticated human user on whose behalf an Agent submits an Action Request, derived only from a validated Requester Session Reference.
- **Suspension:** A human-applied state that blocks an Agent, or an action category within a Use Case, until a human resumes it.
- **Action Category:** A Tool operation type (such as FINANCIAL or EXTERNAL_COMMUNICATION) within one Use Case.
- **Resource Version:** The registered version of the Dataset or Tool that an Action Request targets.
- **Demonstration Outbox:** A local store inside the System (the customer_messages_demo fixture) that holds approved demonstration messages. Nothing in it is sent anywhere.
- **Recorded Inventory:** The set of Assets that authenticated users have explicitly registered. It is not produced by discovery and is not a complete list of an organization's AI systems.
- **Retention Metadata:** An informational audit-retention setting that the MVP displays and exports but does not enforce.
- **Environment Reset:** A documented operator procedure, outside the application's agent interfaces and normal application APIs, that tears down and recreates the whole synthetic demonstration environment.
- **Reset Maintenance Mode:** A System state, entered at the start of an Environment Reset, in which the System accepts no new work, starts no Execution, releases no output, and permits only the operations listed in Requirement 29.
- **Pre-Reset Evidence Export:** A redacted export of the Evidence Bundles for all Action Requests, plus the redacted Audit Events, taken before an Environment Reset.
- **Suspension Request:** A recorded request from an Accountable Owner other than the Security Owner asking for an Agent or Action Category to be suspended. It has no enforcement effect until an authorized user applies a Suspension.
- **Customer-Facing Draft Preview:** A display of an Agent-drafted response intended for a customer, such as a draft bound for the Demonstration Outbox.
- **Policy Engine:** The deterministic component that evaluates Action Requests against Permissions and Policy.
- **Action Request:** An immutable record of one proposed operation, including its target and all Material Parameters.
- **Material Parameters:** Every request attribute that affects what the action does or how it is governed: the immutable business parameters (agent identity and version, action type, target resource and version, operation, requested fields, Declared Purpose, environment, and action-specific values such as refund amount, currency, and target record) plus the stable, resolved authorization context (the authenticated Supported Integration and the Requester's account). Material Parameters exclude raw credentials, tokens, Requester Session References, client timestamps, Correlation IDs, the Idempotency Key, and transport metadata that can vary between retries; those are still authenticated and validated on every submission but are not part of the Request Digest.
- **Request Digest:** A cryptographic digest computed by the System over the canonical form of an Action Request's Material Parameters.
- **High-Impact Action:** An action that requires human Approval under Requirement 7.
- **Decision:** The Gateway's result for an Action Request: ALLOW, DENY, REQUIRE_APPROVAL, or UNKNOWN_OR_INCOMPLETE.
- **Reason Code:** A stable machine-readable code explaining a Decision or rejection. Codes from the original draft: AGENT_NOT_REGISTERED, AGENT_VERSION_MISMATCH, PURPOSE_NOT_APPROVED, DATASET_ACCESS_NOT_APPROVED, PROHIBITED_FIELD_REQUESTED, TOOL_ACCESS_NOT_APPROVED, HUMAN_APPROVAL_REQUIRED, APPROVAL_REQUEST_MISMATCH, APPROVAL_ALREADY_USED, APPROVAL_EXPIRED, GOVERNANCE_CONTEXT_INCOMPLETE. Codes added during refactoring: CALLER_IDENTITY_MISMATCH, POLICY_EVALUATION_FAILED, APPROVAL_NOT_GRANTED, APPROVAL_POLICY_CHANGED, ACTION_ALREADY_EXECUTED, AUDIT_WRITE_FAILED, USE_CASE_NOT_ACTIVE, ACTION_CATEGORY_SUSPENDED, REQUESTER_CANNOT_APPROVE, RESOURCE_VERSION_CHANGED, REQUEST_PARAMETERS_CHANGED, AGENT_NOT_ACTIVE, POLICY_APPLICABILITY_UNKNOWN, ENVIRONMENT_RESET_IN_PROGRESS, APPROVAL_INVALIDATED, ACTION_IN_PROGRESS, APPROVER_NOT_ELIGIBLE, APPROVAL_TASK_NOT_PENDING, APPROVAL_PARAMETERS_NOT_VISIBLE, IDEMPOTENCY_KEY_CONFLICT, ENVIRONMENT_GENERATION_MISMATCH, INTEGRATION_RETIRED. IDEMPOTENCY_KEY_CONFLICT means a scoped Idempotency Key is already bound to a request with different Material Parameters. ENVIRONMENT_GENERATION_MISMATCH means a request, attempt, lookup, or Requester Session Reference belongs to an Environment Generation other than the current one. ACTION_IN_PROGRESS means another attempt currently holds the request's Execution Concurrency Boundary. ACTION_ALREADY_EXECUTED is used only when success has been confirmed as committed. AGENT_NOT_REGISTERED means no registered Agent matches the authenticated caller. AGENT_NOT_ACTIVE means the Agent is registered but its status is DRAFT, SUSPENDED, or RETIRED. INTEGRATION_RETIRED (added by an explicitly approved semantic correction in the S3 closeout) is the stored closure reason of an open local Action Request that was closed because the Supported Integration it was submitted through was retired. It is recorded in request metadata and Audit Events visible to authorized users. A caller presenting the credential of a retired Integration receives only the generic authentication failure, and revoking a credential without retiring the Integration does not close requests or use this code.
- **Approval Task:** A request for the current holder of one Accountable Owner role to approve or reject one Action Request.
- **Approval Task Status:** One of PENDING, APPROVED, REJECTED, EXPIRED, or INVALIDATED. Only PENDING is non-terminal.
- **Approval:** A recorded APPROVE decision by an eligible Accountable Owner, bound to one Action Request ID and the Request Digest of that underlying immutable request, with an expiry time.
- **Approval Status:** One of APPROVED, CONSUMED, EXPIRED, or INVALIDATED. Only APPROVED is non-terminal, and no Approval ever returns to APPROVED.
- **Consumed Approval:** An Approval that has authorized an Execution and can never authorize another.
- **Execution:** The System performing a governed operation: a Local Governed Write or Local Governed Read at its Execution Commit Point, or the outbound dispatch of a Hosted Model Operation.
- **Local Governed Write:** A governed change, such as a refund request or an outbox publication, that the System itself applies to a Demonstration Fixture stored in the same transactional database as Action Requests, Approval Tasks, Approvals, and Audit Events.
- **Local Governed Read:** A governed read of a Demonstration Fixture that the System itself performs in that same database.
- **Hosted Model Operation:** A governed call from the System to an external model provider, such as drafting a support response.
- **Execution Concurrency Boundary:** The concurrency-control scope for one Action Request. Within it, Execution attempts, approval decisions on its Approval Task, and every governance mutation that can affect its authorization are placed in one serialization order. Governance mutations here include suspension, lifecycle transitions, Permission, Policy and owner changes, and invalidation.
- **Execution Commit Point:** The successful commit of one database transaction that, under the Execution Concurrency Boundary, validates current authorization; verifies request eligibility and any required Approval; consumes the Approval where applicable; applies the local fixture mutation or performs the local read; and records the successful request outcome and Execution Evidence.
- **Execution Evidence:** The Audit Events written inside the Execution Commit Point transaction: the authorization and intent event, the Approval consumption, the mutation or data-access record, and the success outcome.
- **Dispatch Reservation:** The committed transaction that records authorization and intent for a Hosted Model Operation and sets its request to DISPATCHED, before anything is sent to the provider. A crash after the reservation may mean nothing was dispatched.
- **Re-evaluation Record:** An appended record of an authorization check performed after the initial Decision: at an Execution Commit Point, during an applicability re-evaluation, or before Hosted Model Operation output is released. It is linked to the initial Decision and never replaces it.
- **Finding:** A structured result of one check, with a finding ID, the check that produced it, and its Reason Code. One evaluation can produce several Findings.
- **Primary Reason Code:** The single Reason Code that an external response exposes, selected from the Findings by the precedence in Requirement 33.
- **Operation Receipt:** The minimal redacted record of a committed Local Governed Write, recorded at commit. It contains only the request ID, outcome reference, operation type, completion timestamp, completion status, and, where needed, an authorized synthetic target identifier. It never contains raw Material Parameters, customer data, or model output.
- **Output Release Request:** An explicit, authenticated request to receive the stored output of a Hosted Model Operation. It is served only from the stored result and never invokes the model provider.
- **Action Request Status:** One of INCOMPLETE, DENIED, AWAITING_APPROVAL, AUTHORIZED, BLOCKED_PENDING_REVIEW, DISPATCHED, RESULT_RECORDED, EXECUTED, FAILED, OUTCOME_UNKNOWN, OUTPUT_WITHHELD, or EXPIRED. INCOMPLETE, DENIED, EXECUTED, FAILED, OUTCOME_UNKNOWN, OUTPUT_WITHHELD, and EXPIRED are terminal. FAILED is used only for deterministic failures and provider-reported errors, never for a retryable transient condition.
- **Response-Only Result:** A rejection or error returned to the caller but never stored as an Action Request Status: AUDIT_WRITE_FAILED, storage errors, ACTION_IN_PROGRESS, ENVIRONMENT_RESET_IN_PROGRESS, IDEMPOTENCY_KEY_CONFLICT, ENVIRONMENT_GENERATION_MISMATCH, and schema validation errors.
- **Idempotency Key:** A caller-generated identifier for one intended governed operation. The caller creates it before the first submission and reuses it for every retry of that operation. It is separate from the Correlation ID and is not a Material Parameter.
- **Idempotency Scope:** The current Environment Generation, the authenticated Supported Integration, and the authenticated Requester's account, all derived from trusted authentication. A scoped Idempotency Key is unique within its Idempotency Scope. The scope never includes a Requester Session Reference or any other short-lived session token, so refreshing a session does not change it.
- **Idempotency Mapping:** The durable record binding a scoped Idempotency Key to one Action Request ID and its Request Digest.
- **Environment Generation:** The identifier of one lifetime of the demonstration environment, from its creation until its next Environment Reset.
- **Requester Session Reference:** A System-issued, expiring reference to an authenticated human session. The Supported Integration presents it with an Action Request, and the System validates it server-side.
- **Operator:** A person acting through the trusted command-line interface of the hosting environment, identified in Audit Events by a configured operator identity. Operator is not a System role and is not available to Agents or web users.
- **Quiescence:** A confirmed condition in which no Execution Commit Point transaction is open, no Hosted Model Operation is DISPATCHED within its model timeout, and no application worker or callback remains able to mutate environment state or release output.
- **Authoritative Audit Ledger:** The Audit Events stored by the System. Operational error logs are not part of it.
- **Revalidation:** The authorization checks performed at an Execution Commit Point, or before Hosted Model Operation output is released.
- **Trusted Context:** Identity and execution context established by the System from authenticated server-side sessions or authenticated Supported Integration credentials, never solely from client-supplied fields.
- **Audit Event:** An append-only record of a material governance action or outcome.
- **Pre-Execution Audit Record:** The authorization and intent Audit Event. For a local operation it is inserted inside the Execution Commit Point transaction before the local operation is attempted, and it becomes durable together with the effect at commit. For a Hosted Model Operation it is committed in the Dispatch Reservation.
- **Append-Only:** A property enforced by application controls: the System exposes no operation that updates or deletes an existing Audit Event.
- **Correlation ID:** A trace identifier linking Audit Events for an Action Request. It need not be unique per action and is never used for deduplication.
- **Redaction:** Removing or masking credential values and sensitive field values before they are stored in logs, Audit Events, user interfaces, or exports.
- **Monitoring Check:** One of the specific deterministic checks defined in Requirement 18, with a check ID, defined inputs, and a configured threshold.
- **Alert:** A monitoring record with severity, evidence, affected Agent, owner, recommended action, and status.
- **Evidence Bundle:** A JSON export of the governance evidence for one Action Request.
- **Demonstration Fixture:** A synthetic, clearly labeled dataset or target used in the demonstration.
- **Fail Closed:** Prevent Execution when required authorization, approval, identity, or audit preconditions cannot be established.

## Requirements

### Requirement 1: Agent Inventory and Lifecycle

**User Story:** As an AI platform engineer, I want every AI agent registered with its identity, version, purpose, and lifecycle status, so that only known, active agents can act through PurposeGovGate.

**Traceability:** FR-INV-01, FR-INV-02, FR-INV-04, FR-INV-05, FR-INV-06, FR-INV-07, SCOPE-1, RULE-01 (split into AGENT_NOT_REGISTERED and AGENT_NOT_ACTIVE), CLAR-1

#### Acceptance Criteria

1. WHEN an authenticated Administrator submits an agent record containing a unique agent identifier, name, version, description, environment, linked Use Case, owner, and Approved Purpose, THE System SHALL create the agent record.
2. IF a submitted agent record omits or provides an invalid value for any field listed in criterion 1, THEN THE System SHALL reject the record and identify each missing or invalid field.
3. THE System SHALL maintain each agent's lifecycle status as exactly one of DRAFT, ACTIVE, SUSPENDED, or RETIRED.
4. WHILE a registered agent's status is DRAFT, SUSPENDED, or RETIRED, THE System SHALL return DENY with Reason Code AGENT_NOT_ACTIVE for every Action Request from that agent.
5. WHEN an Administrator changes an agent's version, Approved Purpose, environment, linked Use Case, owner, or status, THE System SHALL record a version-history entry containing the previous value, the new value, the acting user, and a UTC timestamp.
6. IF an Agent principal attempts to create, modify, or change the status of any agent record, THEN THE System SHALL reject the operation and record an Audit Event.
7. WHEN a user opens an agent detail view, THE System SHALL display the agent's identity, version, Approved Purpose, Risk Tier, Accountable Owners, approved Datasets and fields, approved Tools and operations, High-Impact Actions, recent action history, active Alerts, and a link to its audit trail.

### Requirement 2: Model, Vendor, and Integration Inventory

**User Story:** As a governance engineer, I want the models, vendors, and integrations behind each use case recorded alongside agents, tools, and datasets, so that the inventory covers every AI asset a use case depends on.

**Traceability:** SCOPE-2, SCOPE-5, FR-UC-03, FR-TOOL-02, Glossary "Asset" in original draft, OOS (automatic discovery), REV-1, REV-2

#### Acceptance Criteria

1. WHEN an authenticated Administrator registers a Model, THE System SHALL record its name, version, Vendor, owner, description, and status.
2. WHEN an authenticated Administrator registers a Vendor, THE System SHALL record its name, description, owner, and status.
3. WHEN an authenticated Administrator registers an Integration, THE System SHALL record its name, Vendor, version, owner, description, and status.
4. IF a submitted Model, Vendor, or Integration record omits a field listed in criteria 1 to 3, THEN THE System SHALL reject the record and identify each missing field.
5. THE System SHALL maintain the status of each Model, Vendor, and Integration as exactly one of ACTIVE or RETIRED.
6. IF a user attempts to delete a Model, Vendor, or Integration that has associated Audit Events, THEN THE System SHALL reject the deletion and offer retirement instead.
7. WHEN a user opens the asset inventory, THE System SHALL list registered Models, Agents, Tools, Vendors, Datasets, and Integrations with their owners and status.
8. THE System SHALL add Assets to the inventory only through explicit registration by an authenticated user.
9. THE System SHALL record, for each Dataset, Tool, Model, and Integration, the Use Cases it is linked to, and, for each Vendor, the Models, Tools, and Integrations it provides.
10. WHEN a user opens the asset inventory, THE System SHALL mark as "unlinked" every Dataset, Tool, Model, or Integration that is linked to no Use Case, and every Vendor that provides no Asset linked to a Use Case.
11. THE System SHALL label the asset inventory as a Recorded Inventory of explicitly registered Assets and SHALL NOT state or imply that it lists every AI system in an organization or that it discovers Assets automatically.

### Requirement 3: Dataset Registry and Field Classification

**User Story:** As a data owner, I want each dataset registered with its version, owner, approved purposes, and field classifications, so that agent access can be limited to the fields a purpose actually needs.

**Traceability:** FR-DATA-01, FR-DATA-02, FR-DATA-03, FR-DATA-05, FR-DATA-06, FR-DATA-07, SCOPE-4

#### Acceptance Criteria

1. WHEN an authenticated Administrator submits a dataset record containing a name, version, owner, dataset classification, description, source system, approved purposes, and field definitions, THE System SHALL create the dataset record.
2. IF a submitted dataset record omits any field listed in criterion 1, THEN THE System SHALL reject the record and identify each missing field.
3. THE System SHALL require each dataset field to carry exactly one classification of PUBLIC, INTERNAL, SENSITIVE, RESTRICTED, or PROHIBITED.
4. WHEN an Administrator registers a new version of a dataset, THE System SHALL assign it a distinct version identifier and retain every previous version identifier.
5. IF a user attempts to delete a dataset that has associated Audit Events, THEN THE System SHALL reject the deletion and offer retirement instead.
6. WHEN a user opens a dataset detail view, THE System SHALL display which Agents hold Permissions for the dataset, for which purpose, which fields, and under which Policy Version.

### Requirement 4: Tool Registry and Operation Types

**User Story:** As an AI platform engineer, I want each tool registered with its provider, operation type, and risk level, so that the System knows which tool operations are low risk and which need human approval.

**Traceability:** FR-TOOL-01, FR-TOOL-02, FR-TOOL-03, FR-TOOL-05, FR-TOOL-06, FR-TOOL-07, SCOPE-5

#### Acceptance Criteria

1. WHEN an authenticated Administrator submits a tool record containing a name, provider Vendor, operation type, owner, description, risk level, and version, THE System SHALL create the tool record.
2. IF a submitted tool record omits any field listed in criterion 1, THEN THE System SHALL reject the record and identify each missing field.
3. THE System SHALL require each tool to have exactly one operation type of READ, WRITE, EXTERNAL_COMMUNICATION, FINANCIAL, DEPLOYMENT, or DESTRUCTIVE.
4. THE System SHALL require each tool to have exactly one risk level of LOW, MEDIUM, HIGH, or CRITICAL.
5. WHEN an Administrator registers a new version of a tool, THE System SHALL assign it a distinct version identifier and retain every previous version identifier.
6. IF a user attempts to delete a tool that has associated Audit Events, THEN THE System SHALL reject the deletion and offer retirement instead.
7. WHEN a user opens a tool detail view, THE System SHALL display which Agents hold Permissions to invoke the tool, for which purpose, and under which Policy Version.

### Requirement 5: AI Use-Case Registry

**User Story:** As a business owner, I want each AI use case registered with its purpose, risk tier, linked assets, and lifecycle status, so that every agent action can be traced to an approved business activity.

**Traceability:** FR-UC-01, FR-UC-02, FR-UC-03, FR-UC-04, FR-UC-05, FR-UC-06, SCOPE-2, DEC-6, REV-1

#### Acceptance Criteria

1. WHEN an authenticated Administrator submits a use-case record containing a name, description, intended purpose, Business Owner, Risk Tier, deployment environment, and lifecycle status, THE System SHALL create the use-case record.
2. IF a submitted use-case record omits any field listed in criterion 1, THEN THE System SHALL reject the record and identify each missing field.
3. THE System SHALL allow an Administrator to link Agents, Datasets, Tools, Models, Vendors, and Integrations to a Use Case.
4. THE System SHALL maintain each Use Case's lifecycle status as exactly one of DRAFT, ACTIVE, SUSPENDED, or RETIRED.
5. WHILE a Use Case's status is not ACTIVE, THE System SHALL return DENY with Reason Code USE_CASE_NOT_ACTIVE for every Action Request from an Agent linked to that Use Case.
6. WHEN an Administrator changes a Use Case's intended purpose, Risk Tier, Accountable Owners, environment, linked Assets, or status, THE System SHALL increment the use-case version and record a version-history entry with the previous value, new value, acting user, and UTC timestamp.
7. IF a user attempts to delete a Use Case that has associated Audit Events, THEN THE System SHALL reject the deletion and offer retirement instead.
8. WHEN a user opens a use-case detail view, THE System SHALL display the Use Case's Agents, Datasets, Tools, Models, Vendors, Integrations, Accountable Owners, and applicable Policy Version.
9. THE System SHALL link each Agent to exactly one Use Case.
10. THE System SHALL NOT use PURPOSE_NOT_APPROVED to report a Use Case or Agent lifecycle-state failure.

### Requirement 6: Named Accountable Owners

**User Story:** As a security or legal reviewer, I want every use case to have named business, security, legal, and data owners, so that a specific person is accountable for each governance decision.

**Traceability:** FR-INV-03, FR-RISK-03 (strengthened), FR-UC-02, PRIN-4, SCOPE-1, original data model (use_cases owner fields), DEC-2, AR-C4

#### Acceptance Criteria

1. THE System SHALL allow an authenticated Administrator to assign a Business Owner, Data Owner, Security Owner, and Legal Owner to each Use Case.
2. IF an Administrator attempts to set a Use Case to ACTIVE while any of its Business Owner, Data Owner, Security Owner, or Legal Owner is unassigned, THEN THE System SHALL reject the status change and identify each missing owner.
3. IF an Administrator assigns an Agent principal, or any identity that is not an individual human user account, as an Accountable Owner, THEN THE System SHALL reject the assignment.
4. WHEN an Accountable Owner assignment changes, THE System SHALL record a version-history entry and an Audit Event identifying the previous owner, the new owner, the role, and the acting user.
5. WHEN a user views a Use Case or one of its Agents, THE System SHALL display the name and role of each Accountable Owner.
6. THE System SHALL allow one authenticated human user to hold more than one Accountable Owner role for the same Use Case in the MVP.
7. WHEN one user holds more than one Accountable Owner role for a Use Case, THE System SHALL display each role that user holds.
8. IF an Administrator attempts to remove a required Accountable Owner from an ACTIVE Use Case without assigning a replacement in the same operation or setting the Use Case to a non-ACTIVE status in that operation, THEN THE System SHALL reject the change.

### Requirement 7: Use-Case Risk Classification

**User Story:** As a governance engineer, I want each use case classified into an internal risk tier with visible consequences, so that high-impact actions are consistently routed to human approval.

**Traceability:** FR-RISK-01, FR-RISK-02, FR-RISK-04, FR-RISK-05, FR-RISK-06, FR-RISK-07, FR-TOOL-04, SCOPE-3, PRIN-8, AMB-8

#### Acceptance Criteria

1. THE System SHALL assign exactly one Risk Tier of LOW, MEDIUM, HIGH, or CRITICAL to each Use Case.
2. WHEN an Administrator selects a Risk Tier, THE System SHALL display these classification guidelines: LOW for internal drafting, research, or non-sensitive summarization; MEDIUM for internal operational workflows using limited sensitive data; HIGH for customer communication, financial decision support, hiring-related processing, or production-affecting actions; CRITICAL for payments, legal commitments, production deployments, or irreversible destructive operations.
3. WHEN an Administrator selects a Risk Tier, THE System SHALL display that tier's governance consequences, including which actions will require human approval, before the Use Case can be saved.
4. THE System SHALL treat as a High-Impact Action every action whose Tool has risk level CRITICAL or operation type FINANCIAL, DEPLOYMENT, or DESTRUCTIVE.
5. WHERE the Policy configures a HIGH-risk Tool operation as requiring approval, THE System SHALL treat that operation as a High-Impact Action.
6. WHEN an Administrator requests a change of a Use Case's Risk Tier from CRITICAL to a lower tier, THE System SHALL apply the change only after recording a reason and an approval from an authorized Reviewer.
7. IF a request to lower a Risk Tier from CRITICAL lacks a reason or an authorized Reviewer's approval, THEN THE System SHALL reject the change and keep the tier as CRITICAL.
8. THE System SHALL label Risk Tiers in every view and export as internal governance classifications under configured Policy.
9. THE System SHALL NOT present a Risk Tier as a legal, regulatory, or compliance determination.

### Requirement 8: Purpose-Bound Least-Privilege Permissions

**User Story:** As a data owner, I want agents to receive only explicit, purpose-bound permissions for specific datasets, fields, tools, and operations, so that an agent cannot reach data or tools beyond its approved purpose.

**Traceability:** FR-PERM-01 to FR-PERM-10, FR-DATA-04, NFR-SEC-03, SCOPE-6, PRIN-2, PRIN-3, RULE-03, RULE-04, RULE-05, RULE-06, REV-1

#### Acceptance Criteria

1. THE System SHALL authorize dataset access only when an ACTIVE Permission matches the Agent, Dataset, dataset version, Approved Purpose, operation, environment, every requested field, and the current time.
2. THE System SHALL authorize tool invocation only when an ACTIVE Permission matches the Agent, Tool, Approved Purpose, operation, environment, and the current time.
3. IF no ACTIVE Permission matches a dataset-access request, including a request for an unapproved dataset version or a field outside the Permission's allowed fields, THEN THE System SHALL return DENY with Reason Code DATASET_ACCESS_NOT_APPROVED.
4. IF no ACTIVE Permission matches a tool-invocation request, including a request for an unapproved operation or an unregistered or retired Tool, THEN THE System SHALL return DENY with Reason Code TOOL_ACCESS_NOT_APPROVED.
5. IF any requested field is classified PROHIBITED, THEN THE System SHALL return DENY with Reason Code PROHIBITED_FIELD_REQUESTED regardless of any Permission, Policy, or Approval.
6. THE System SHALL determine the authoritative purpose of an Action Request from the requesting Agent's registered Use Case.
7. IF an Action Request's Declared Purpose does not match the Agent's Approved Purpose, THEN THE System SHALL return DENY with Reason Code PURPOSE_NOT_APPROVED.
8. IF the current time is outside a Permission's validity window, THEN THE System SHALL treat that Permission as EXPIRED and SHALL NOT use it to authorize any request.
9. WHEN an Administrator revokes a Permission, THE System SHALL set the Permission's status to REVOKED and SHALL NOT use it to authorize any later request.
10. IF an Agent principal attempts to create, modify, or delete any Permission, Policy, or Approval record, including its own, THEN THE System SHALL reject the operation and record an Audit Event.
11. WHEN a user opens an Agent's permission summary, THE System SHALL display its allowed Datasets, fields, Tools, operations, environments, and expiry times.
12. IF the requested Dataset or Tool is not linked to the requesting Agent's Use Case, THEN THE System SHALL return DENY with Reason Code DATASET_ACCESS_NOT_APPROVED or TOOL_ACCESS_NOT_APPROVED respectively, regardless of any Permission.

### Requirement 9: Authentication, Authorization, and Trusted Identity

**User Story:** As a security reviewer, I want caller and approver identities derived only from authenticated server context, so that no client can impersonate an agent, owner, or approver by supplying an identity field.

**Traceability:** FR-GATE-10, FR-APPR-05, FR-APPR-08, NFR-SEC-01, NFR-SEC-02, NFR-SEC-09, NFR-SEC-10, PRIN-2, AMB-3, DEC-2, AR-B6, AP-U9, AP-IDEM

#### Acceptance Criteria

1. THE System SHALL derive the requesting Agent's identity solely from the authenticated Supported Integration credential presented to the Gateway.
2. THE System SHALL derive the identity of every human user, including Administrators, Reviewers, Auditors, and approvers, solely from the authenticated server-side session.
3. THE System SHALL accept end-user, session, and environment context for an Action Request only from an authenticated Supported Integration and SHALL record that context as Trusted Context.
4. IF a request body includes an agent identifier, user identifier, or approver identifier that differs from the identity derived from authentication, THEN THE System SHALL reject the request with Reason Code CALLER_IDENTITY_MISMATCH and record an Audit Event.
5. IF a request to the Gateway carries no valid Supported Integration credential, THEN THE System SHALL reject the request without evaluating it and record an Audit Event.
6. THE System SHALL require authentication for every administrative, approval, alert-management, audit-viewing, and export operation.
7. THE System SHALL enforce role-based authorization for every operation using the roles Administrator, Business Owner, Data Owner, Security Owner, Legal Owner, Reviewer, and Auditor.
8. THE System SHALL NOT allow an Agent principal to hold a human role or act as an approver.
9. WHERE the System is deployed outside a local development machine, THE System SHALL serve all traffic over HTTPS.
10. THE System SHALL reject state-changing browser requests that lack valid cross-site request forgery protection.
11. THE System SHALL derive the Requester of each Action Request solely from a Requester Session Reference, and SHALL accept the reference only after validating server-side its issuer, its expiry, the Requester it identifies, its binding to the authenticated Supported Integration presenting it, and its issuance in the current Environment Generation.
12. THE System SHALL NOT accept a supplied user identifier as the Requester, and SHALL NOT write raw session tokens or usable Requester Session References to logs, Audit Events, user interfaces, MCP responses, or exports.

### Requirement 10: Action Request Intake and Validation

**User Story:** As an AI platform engineer, I want every proposed agent action submitted as a complete, schema-valid, immutable request, so that the governance decision is made on exactly what will execute.

**Traceability:** FR-GATE-01, FR-GATE-02, FR-GATE-03, FR-GATE-07, FR-GATE-08, FR-GATE-09, NFR-SEC-07, NFR-SEC-08, NFR-AUD-02, RULE-01, RULE-02, RULE-11, SCOPE-7, AMB-4, DEC-2, DEC-4, CLAR-1, AR-B6, AP-U8, AP-U9, AP-IDEM

#### Acceptance Criteria

1. THE System SHALL provide a structured action-request interface through which the Supported Integration submits each proposed action before Execution.
2. THE System SHALL require each Action Request to include the agent version, action type, target resource and its version, operation, requested fields where applicable, Declared Purpose, action-specific Material Parameters, Idempotency Key, Environment Generation identifier, Correlation ID, and request timestamp.
3. IF an Action Request is malformed, exceeds the configured size limit, or contains fields not defined by the request schema, THEN THE System SHALL reject it without evaluation, return a structured validation error, and record an Audit Event when the audit store is writable.
4. IF required governance context is missing or invalid, THEN THE System SHALL return UNKNOWN_OR_INCOMPLETE with Reason Code GOVERNANCE_CONTEXT_INCOMPLETE.
5. IF the authenticated Agent does not match any registered Agent, THEN THE System SHALL return DENY with Reason Code AGENT_NOT_REGISTERED.
6. IF the requested agent version does not match the ACTIVE registered agent version, THEN THE System SHALL return DENY with Reason Code AGENT_VERSION_MISMATCH.
7. WHEN the System accepts an Action Request, THE System SHALL assign it a unique request ID, record its Correlation ID, and compute its Request Digest over the canonical form of all Material Parameters.
8. THE System SHALL store each Action Request immutably and SHALL NOT allow any Material Parameter to change after the request ID is assigned.
9. IF a caller needs to change any Material Parameter of a submitted Action Request, THEN THE System SHALL require a new Action Request with a new request ID.
10. WHEN the System accepts an Action Request, THE System SHALL durably record the request, its initial Decision, and their Audit Events in the Authoritative Audit Ledger before returning the Decision; this applies to accepted requests that are denied or incomplete.
11. IF an Action Request carries no Requester Session Reference, or its reference fails validation under Requirement 9.11, THEN THE System SHALL return UNKNOWN_OR_INCOMPLETE with Reason Code GOVERNANCE_CONTEXT_INCOMPLETE.
12. IF the storage required by criterion 10 is unavailable, THEN THE System SHALL reject the Action Request without any Execution and return a Response-Only Result, acknowledging that the rejected attempt itself can go unrecorded.

### Requirement 11: Deterministic Pre-Execution Authorization

**User Story:** As a governance engineer, I want every action request evaluated by deterministic rules before execution, with a clear explanation, so that decisions are predictable, reviewable, and fail closed.

**Traceability:** FR-GATE-04, FR-GATE-05, FR-GATE-06, NFR-REL-01, NFR-UX-02, PRIN-1, PRIN-5, PRIN-7, RULE-01 to RULE-07, RULE-11, SCOPE-7, AMB-1, AMB-2, CLAR-1, AR-B10, AR-B11, AR-N4, AP-U1

#### Acceptance Criteria

1. WHEN the System accepts an Action Request, THE System SHALL evaluate it before any Execution and record exactly one initial Decision of ALLOW, DENY, REQUIRE_APPROVAL, or UNKNOWN_OR_INCOMPLETE.
2. THE System SHALL compute each Decision with deterministic configured rules, so that the same Action Request, Permissions, Policy Version, and registry state always produce the same Decision and Reason Code.
3. THE System SHALL apply Decisions in this precedence: UNKNOWN_OR_INCOMPLETE when required governance context is missing; otherwise DENY when any deny rule matches; otherwise REQUIRE_APPROVAL when the action is a High-Impact Action without a valid Approval; otherwise ALLOW.
4. IF any deny rule matches an Action Request, THEN THE System SHALL return DENY as a Hard Authorization Denial and SHALL NOT create an Approval Task for that request.
5. IF the Decision is UNKNOWN_OR_INCOMPLETE, THEN THE System SHALL NOT execute the action and SHALL NOT create an Approval Task for it.
6. WHEN an Action Request receives UNKNOWN_OR_INCOMPLETE, THE System SHALL require a new, complete Action Request before the action can be evaluated again.
7. THE System SHALL perform an Execution only when the initial Decision is ALLOW and the Execution runs in the same call under Requirement 31.3 or Requirement 32.1, or when the request is AUTHORIZED after a valid Approval and its Execution Commit Point or Dispatch Reservation passes Revalidation.
8. IF the Policy Engine cannot complete an evaluation, THEN THE System SHALL NOT execute the action and SHALL return UNKNOWN_OR_INCOMPLETE with Reason Code POLICY_EVALUATION_FAILED.
9. WHEN the System returns a Decision, THE System SHALL include, except as limited by criterion 12, the Decision, Primary Reason Code, plain-language explanation, matched Policy Version, matched rules, Applicable Rule Set, requested resource, required approver role where applicable, Approval Task ID where applicable, and Audit Event ID.
10. WHEN the System returns DENY, THE System SHALL state in the explanation which resource was denied and why it falls outside the Agent's Approved Purpose or Permissions, except as limited by criterion 12.
11. WHERE the System shows an AI-generated explanation or summary, THE System SHALL label it as AI-generated and SHALL NOT use it as an input to any Decision.
12. WHEN the System returns AGENT_NOT_REGISTERED, AGENT_NOT_ACTIVE, ACTION_CATEGORY_SUSPENDED, or USE_CASE_NOT_ACTIVE to an Agent, THE System SHALL include only the Decision, Reason Code, a generic explanation, and the Audit Event ID, and SHALL NOT include the lifecycle status value, suspension reason, acting user, or timestamps.
13. THE System SHALL show detailed lifecycle information (lifecycle status, suspension or retirement reason, acting user, and timestamps) only to authenticated human users with the Administrator, Reviewer, or Auditor role, or an Accountable Owner role for the affected Use Case.
14. THE System SHALL generate the authoritative explanation of every Decision and Re-evaluation Record from a deterministic template keyed by its Primary Reason Code and Findings.
15. THE System SHALL record every authorization check after the initial Decision as a Re-evaluation Record linked to that Decision, and SHALL NOT modify the initial Decision.

### Requirement 12: Human Approval for High-Impact Actions

**User Story:** As a business owner, I want to approve or reject one specific high-impact request with full knowledge of its parameters, so that my approval cannot be stretched to cover a different or altered action.

**Traceability:** FR-APPR-01 to FR-APPR-08 (FR-APPR-08 extended to the Requester), FR-APPR-10, FR-RISK-04, FR-RISK-05, FR-TOOL-04, RULE-07, RULE-08, SCOPE-8, PRIN-4, AC-03, AC-04, AMB-2, AMB-3, AMB-4, DEC-2, DEC-4, AR-B5, AR-B8, AR-C4, AR-N10, AP-U2, AP-U6

#### Acceptance Criteria

1. WHEN the Decision for an Action Request is REQUIRE_APPROVAL, THE System SHALL return Reason Code HUMAN_APPROVAL_REQUIRED, set the request to AWAITING_APPROVAL, and create one Approval Task with status PENDING bound to that request ID and Request Digest, in the same transaction as the request and its Decision.
2. WHEN the System creates an Approval Task, THE System SHALL route it to the named Accountable Owner holding the approver role that the Policy assigns to the action category.
3. WHEN an eligible approver opens an Approval Task, THE System SHALL display the request's Material Parameters with Redaction under Requirement 17, including for a refund the synthetic amount, currency, and target identifier, together with the Risk Tier, matched Policy Version, required approver role, and expiry time.
4. THE System SHALL accept an approval decision only as an explicit APPROVE or REJECT, only while the Approval Task is PENDING and its Action Request is not BLOCKED_PENDING_REVIEW, and only from an authenticated human user who currently holds the required Accountable Owner role for the Use Case and is not the Requester of that Action Request.
5. IF an approval decision is submitted by an Agent principal, or by a user who does not currently hold the required Accountable Owner role, THEN THE System SHALL reject the decision with Reason Code APPROVER_NOT_ELIGIBLE and record an Audit Event.
6. IF the Request Digest bound to an Approval does not match the Request Digest of the Action Request it is applied to, THEN THE System SHALL reject the Approval with Reason Code APPROVAL_REQUEST_MISMATCH.
7. WHEN an approver submits a decision, THE System SHALL record the approver identity derived from the authenticated session, approver role, decision, UTC timestamp, optional comment, Policy Version, Applicable Rule Set, request ID, and Request Digest.
8. WHEN an approver's REJECT decision is accepted under criterion 4, THE System SHALL set the Approval Task to REJECTED, mark the Action Request as DENIED with Reason Code APPROVAL_NOT_GRANTED, and SHALL NOT execute it.
9. IF an Approval Task remains PENDING beyond the configured approval period, THEN THE System SHALL mark it EXPIRED, set its Action Request to EXPIRED with Reason Code APPROVAL_EXPIRED, and SHALL NOT execute the Action Request.
10. WHEN an approver submits APPROVE, THE System SHALL set an Approval expiry time from the configured validity period.
11. THE System SHALL use an Approval only to satisfy the human-approval requirement and SHALL NOT allow an Approval to override any Hard Authorization Denial.
12. WHEN an Accountable Owner opens the approval queue, THE System SHALL show PENDING Approval Tasks grouped by owner and Risk Tier, each with request ID, Agent name and version, requested action, resource, Risk Tier, Requester, request time, required approver, expiry time, and approve and reject controls.
13. IF the Requester of an Action Request submits an approval decision for that same request, THEN THE System SHALL reject the decision with Reason Code REQUESTER_CANNOT_APPROVE and record an Audit Event.
14. WHEN the Requester views an Approval Task for their own Action Request, THE System SHALL hide the approve and reject controls and state that a different eligible approver is required.
15. IF every user holding the required approver role for the Use Case is the Requester, THEN THE System SHALL mark the Approval Task as having no eligible approver, keep it unexecutable, and let it expire under criterion 9.
16. WHEN an Applicable Policy Change, determined under Requirement 30, occurs, THE System SHALL set every affected APPROVED Approval and PENDING Approval Task to INVALIDATED, set each affected Action Request to DENIED with Reason Code APPROVAL_POLICY_CHANGED, and record an Audit Event for each.
17. WHEN an Unrelated Policy Change, determined under Requirement 30, occurs, THE System SHALL leave existing Approvals and Approval Tasks unchanged.
18. WHEN a caller replaces an Action Request because a Material Parameter changed, THE System SHALL require a new Approval for the new request and SHALL NOT transfer any Approval Task or Approval from the previous request.
19. IF any Material Parameter of an Action Request is classified SENSITIVE or RESTRICTED, or otherwise cannot be shown to the approver under Requirement 17, THEN THE System SHALL reject any APPROVE decision for that request with Reason Code APPROVAL_PARAMETERS_NOT_VISIBLE.
20. IF an approval decision is submitted for an Approval Task that is not PENDING, THEN THE System SHALL reject it with Reason Code APPROVAL_EXPIRED for an expired task, APPROVAL_INVALIDATED for an invalidated task, or APPROVAL_TASK_NOT_PENDING for a task already approved or rejected.
21. THE System SHALL bind each Approval to the request ID and Request Digest of the underlying immutable Action Request, not to the redacted values displayed to the approver.
22. WHEN the holder of an Accountable Owner role for a Use Case changes, THE System SHALL set every PENDING Approval Task and unconsumed APPROVED Approval that requires that role for that Use Case to INVALIDATED, and set each affected Action Request to DENIED with Reason Code APPROVAL_INVALIDATED, in the same transaction as the reassignment.
23. IF the System cannot create the Approval Task for a High-Impact Action, THEN THE System SHALL roll back the intake transaction so that no Action Request is persisted, return a Response-Only Result, and SHALL NOT execute the action.
24. WHEN an APPROVE decision is accepted under criterion 4, THE System SHALL, in one transaction with its Audit Event, set the Approval Task to APPROVED, create the Approval with status APPROVED and the expiry time of criterion 10, and set the Action Request to AUTHORIZED.

### Requirement 13: Execution-Time Revalidation

**User Story:** As a security reviewer, I want agent status, use-case status, permissions, resource versions, applicable policy, approval, and action parameters rechecked immediately before execution, so that an action cannot run on a decision that has gone stale.

**Traceability:** FR-APPR-11, NFR-REL-03, RULE-09, RULE-10, AC-05, AC-07, AMB-5, DEC-4, CLAR-1, CLAR-3, FIN-1, FIN-5, AR-B3, AR-B4, AR-C4, AP-E8

#### Acceptance Criteria

1. WHEN an Execution Commit Point or Dispatch Reservation runs, THE System SHALL fully re-evaluate the Action Request under the Policy, Permissions, and registry state current within the Execution Concurrency Boundary, covering Agent status and version, Use Case status, Action Category suspension, Permissions, Resource Versions, and Rule Applicability, and SHALL proceed only if the result is ALLOW, or REQUIRE_APPROVAL satisfied by a valid Approval.
2. WHEN a High-Impact Action reaches its Execution Commit Point or Dispatch Reservation, THE System SHALL additionally verify that its Approval has status APPROVED, is unexpired, is unconsumed, is bound to the same request ID and Request Digest, and was given by a user who currently holds the required Accountable Owner role and is not the Requester.
3. WHEN an Action Request is about to execute, THE System SHALL recompute the Request Digest from the stored Material Parameters and confirm that it equals the Request Digest recorded at intake and, for a High-Impact Action, the Request Digest bound to the Approval.
4. IF any Revalidation check fails, THEN THE System SHALL NOT execute the action, SHALL record a Re-evaluation Record with every failed Finding, and SHALL close the request under Requirement 31.10 with the Primary Reason Code selected under Requirement 33, except that undetermined applicability is handled under criterion 12.
5. IF an Approval has expired at Revalidation, THEN THE System SHALL return DENY with Reason Code APPROVAL_EXPIRED.
6. IF an Applicable Policy Change, determined under Requirement 30, has occurred since the Approval was recorded, or the Approval was INVALIDATED because of such a change, THEN THE System SHALL return DENY with Reason Code APPROVAL_POLICY_CHANGED.
7. IF only Unrelated Policy Changes have occurred since the Approval was recorded, THEN THE System SHALL NOT deny the action for a policy-change reason.
8. IF a targeted Resource Version differs from the Resource Version recorded in the Action Request, or is no longer active, THEN THE System SHALL return DENY with Reason Code RESOURCE_VERSION_CHANGED.
9. IF the recomputed Request Digest does not match under criterion 3, THEN THE System SHALL return DENY with Reason Code REQUEST_PARAMETERS_CHANGED.
10. IF the user who gave a required Approval no longer holds the required Accountable Owner role at the Execution Commit Point or Dispatch Reservation, THEN THE System SHALL return DENY with Reason Code APPROVAL_INVALIDATED.
11. WHEN a Local Governed Write or Local Governed Read commits, THE System SHALL set the Action Request to EXECUTED in the same transaction as its Execution Evidence.
12. IF the System cannot safely determine at Revalidation whether a policy change since the Approval is applicable, THEN THE System SHALL NOT execute the action and SHALL handle it under Requirement 30.8.
13. IF an Approval has status INVALIDATED for a reason other than an Applicable Policy Change, including Suspension under Requirement 27, THEN THE System SHALL return DENY with Reason Code APPROVAL_INVALIDATED.
14. THE System SHALL place every governance mutation that can affect an Action Request's authorization, and every Execution Commit Point and Dispatch Reservation of that request, in one consistent serialization order, so that an Execution ordered after an applicable governance mutation evaluates the state that mutation produced, and a governance mutation ordered after a committed Execution does not alter that Execution's effect or evidence.
15. THE System SHALL establish the serialization order of criterion 14 with explicit concurrency controls that cover both the governance mutation and the Execution, and SHALL NOT rely solely on running the Execution inside a database transaction.

### Requirement 14: Duplicate Execution and Approval Replay Prevention

**User Story:** As an auditor, I want each action executed at most once and each approval used at most once, even under concurrent requests, so that a single human decision can never authorize repeated or different actions.

**Traceability:** FR-APPR-09, RULE-09, AC-06, TC-005, AMB-6, AR-B2, AR-C3, AP-U3, AP-U7, DES-M1

#### Acceptance Criteria

1. THE System SHALL commit the local effect of a Local Governed Write at most once per Action Request ID.
2. WHEN an Approval authorizes an Execution, THE System SHALL mark the Approval CONSUMED inside the Execution Commit Point or Dispatch Reservation transaction, so that no concurrent attempt can consume the same Approval.
3. IF an Approval that is already CONSUMED is presented to authorize an Execution of another Action Request, THEN THE System SHALL return DENY with Reason Code APPROVAL_ALREADY_USED, reject the attempt without effect, and leave the target request's status unchanged.
4. IF an unconsumed Approval is presented for an Action Request other than the one it is bound to, THEN THE System SHALL return DENY with Reason Code APPROVAL_REQUEST_MISMATCH, reject the attempt without effect, and leave the target request's status unchanged.
5. IF an Execution attempt targets an Action Request whose success has been confirmed as committed, THEN THE System SHALL return ACTION_ALREADY_EXECUTED with a reference to the recorded outcome and, for a Local Governed Write, the Operation Receipt subject to Requirement 34.22, SHALL NOT apply another effect, and SHALL record an Audit Event when the audit store is writable.
6. WHILE one Execution attempt holds an Action Request's Execution Concurrency Boundary, THE System SHALL reject every other attempt on that request with ACTION_IN_PROGRESS as a Response-Only Result, without effect.
7. WHEN two or more approval decisions for the same Approval Task arrive concurrently, THE System SHALL record only the first decision and reject the others with Reason Code APPROVAL_TASK_NOT_PENDING.
8. WHEN a repeated attempt targets a completed Local Governed Read, THE System SHALL return only the request status and outcome reference and SHALL NOT return the data again; returning the data requires a new Action Request.
9. THE System SHALL NOT return ACTION_ALREADY_EXECUTED unless the request's success is confirmed as committed.

### Requirement 15: Audit Evidence Recording

**User Story:** As an auditor, I want every material governance action recorded with who, what, when, why, and under which policy, so that I can reconstruct the full decision path for any agent action.

**Traceability:** FR-AUDIT-01 to FR-AUDIT-07, FR-AUDIT-09, NFR-AUD-02, NFR-AUD-03, NFR-AUD-05, NFR-REL-05, NFR-UX-04, SCOPE-9, AC-05, AR-B9, AR-C7, AP-U8, AP-MON

#### Acceptance Criteria

1. THE System SHALL record in the Authoritative Audit Ledger an Audit Event for each Re-evaluation Record; Dispatch Reservation; hosted result, unknown outcome, or late result; output release or withholding; Quiescence check; Asset, Use Case, or owner registration or update; Policy creation or update; Permission creation, update, or revocation; Action Request; Decision; Approval Task creation; approval decision; Approval expiry; Revalidation result; tool invocation; data access; model input and output summary; Execution outcome; Alert creation; Alert status change; Risk Tier change; Approval invalidation; policy-applicability block and review; Suspension or resumption; Suspension Request; rejected self-approval; Reset Maintenance Mode entry and exit; aborted Environment Reset; and evidence export.
2. THE System SHALL store in each Audit Event an event ID, monotonic sequence number, UTC timestamp, actor identity, actor type of AGENT, USER, or SYSTEM, action, resource type, resource identifier, Decision where applicable, Reason Code where applicable, Correlation ID, Policy Version where applicable, and a redacted payload summary.
3. THE System SHALL record the actor identity in each Audit Event from Trusted Context, or, for Operator actions, from the configured Operator identity.
4. THE System SHALL record whether each Decision was made by the Policy Engine or by a human.
5. WHEN a tool is invoked, THE System SHALL record the tool name, operation, redacted request summary, and result status.
6. WHEN data is accessed, THE System SHALL record the Dataset, dataset version, requested fields, and access Decision.
7. WHEN a supported model action runs, THE System SHALL record a redacted summary of the model input and output.
8. THE System SHALL order Audit Events by monotonic sequence number.
9. WHEN a user opens the audit trail for an Action Request, THE System SHALL show its events in order as a list view and SHALL include actor, actor type, action, resource, Decision, Reason Code, Policy Version, approval details, tool-call details, data-access details, and an export control.
10. WHEN an approved High-Impact Action has executed, THE System SHALL hold Audit Events for its request, Decision, Approval Task creation, approval decision, Revalidation, Execution, and outcome under one Correlation ID.
11. THE System SHALL treat the Authoritative Audit Ledger as the only audit evidence and SHALL NOT present operational error logs as audit evidence.
12. THE System SHALL record in the Audit Event of every Decision and Re-evaluation Record every matching Finding, in addition to the Primary Reason Code.
13. THE System SHALL record rejected attempts that create no persisted state only when the audit store is writable.

### Requirement 16: Append-Only Audit Storage and Write-Before-Execute

**User Story:** As an auditor, I want audit evidence that the application never overwrites or deletes, and actions that never run without their evidence, so that the audit trail can be relied on as a record of what happened.

**Traceability:** FR-AUDIT-08, NFR-AUD-01, NFR-REL-02, NFR-REL-04, PRIN-6, AC-10, AMB-7, AMB-10, DEC-5, REV-5, AR-B3, AR-B9, AP-U8 (NFR-AUD-04 retention moved to Requirement 29)

#### Acceptance Criteria

1. THE System SHALL expose no operation, in any user interface, API, or MCP tool, that updates or deletes an existing Audit Event.
2. IF any user, including an Administrator, attempts to modify or delete an Audit Event through the System, THEN THE System SHALL reject the attempt and record it as a new Audit Event.
3. WHEN a correction to recorded evidence is needed, THE System SHALL record the correction as a new Audit Event that references the original event.
4. WHEN an Execution Commit Point runs, THE System SHALL insert the Pre-Execution Audit Record within that transaction before attempting the local operation, so that the effect and its Execution Evidence become durable together at commit.
5. IF the Pre-Execution Audit Record cannot be inserted, or the Execution Commit Point transaction cannot commit, THEN THE System SHALL roll back so that neither the effect nor any success evidence is committed, SHALL NOT execute the action, and SHALL return AUDIT_WRITE_FAILED as a Response-Only Result.
6. WHEN an audit write fails with a transient error, THE System SHALL retry it under a bounded retry policy with a configured maximum number of attempts before abandoning the enclosing operation.
7. IF the result of a Hosted Model Operation cannot be recorded, THEN THE System SHALL leave the request DISPATCHED and treat it as OUTCOME_UNKNOWN under Requirement 32.7.
8. THE System SHALL NOT delete or expire any Audit Event through the application in the MVP.
9. THE System SHALL describe its audit storage as append-only under normal application controls and SHALL NOT describe it as tamper-proof, permanently immutable, or protected against privileged infrastructure access.
10. WHERE the System hashes or chains Audit Events, THE System SHALL describe the hash or chain only as a way to detect some inconsistencies between stored events, and SHALL NOT describe it as making the audit log tamper-proof or immutable.
11. THE System SHALL commit every governance mutation in the same transaction as its Audit Event, and IF that Audit Event cannot be written, THEN THE System SHALL reject the mutation with AUDIT_WRITE_FAILED and leave state unchanged.
12. THE System SHALL NOT represent any Response-Only Result as a persisted Action Request Status.

### Requirement 17: Redaction and Secret Handling

**User Story:** As a security reviewer, I want credentials and sensitive values kept out of logs, audit records, screens, and exports, so that governance evidence does not itself become a data leak.

**Traceability:** NFR-SEC-04, NFR-SEC-05, NFR-SEC-06, original "Required Kiro steering rules" (governance safety), DEC-5

#### Acceptance Criteria

1. THE System SHALL NOT write raw credentials, API keys, tokens, or session secrets to logs, Audit Events, user interfaces, MCP responses, or Evidence Bundles.
2. THE System SHALL NOT write the full value of any field classified SENSITIVE or RESTRICTED to logs, Audit Events, user interfaces, MCP responses, or Evidence Bundles, and SHALL record the field name and classification instead.
3. WHEN the System stores a model input or output summary, THE System SHALL apply Redaction before storage.
4. THE System SHALL load secrets from configuration outside source control and SHALL NOT include secret values in the repository.
5. THE System SHALL record human actor identity in Audit Events, logs, and Evidence Bundles only as an internal account ID, display name, and role, and SHALL NOT record email addresses, IP addresses, device identifiers, or browser user-agent strings.
6. THE System SHALL record session references in Audit Events and logs only as opaque identifiers that cannot be used to resume the session.

### Requirement 18: Monitoring Checks and Alerts

**User Story:** As an auditor or administrator, I want specific, documented monitoring checks to raise owned, evidenced alerts, so that I can investigate unusual agent behavior while every remediation decision stays with a human.

**Traceability:** FR-MON-01 (18.2), FR-MON-02 (18.3), FR-MON-03 (18.4), FR-MON-04 (18.5), FR-MON-05 (18.6), FR-MON-06 (18.7), FR-MON-07 (18.8, 18.9), FR-MON-08 and FR-MON-09 (18.11), FR-MON-10 (18.12), FR-MON-11 (18.13), RULE-12 (automatic suspension superseded, see Requirement 27), SCOPE-10, AC-09, TC-010, OOS (autonomous remediation, universal hallucination detection), AMB-9, DEC-1, REV-4, CLAR-2, FIN-3, AR-C13, AP-MON

#### Acceptance Criteria

1. THE System SHALL evaluate only the Monitoring Checks defined in criteria 2 to 9, using Audit Events and execution results recorded by the System as inputs and thresholds that an authorized Administrator configures; the stated values are demonstration defaults, and THE System SHALL label each default threshold as a demonstration default wherever it is displayed.
2. WHEN an Agent receives its third DENY, counting DENY Decisions and DENY Re-evaluation Records (demonstration default), for the same Agent, resource, and operation within a rolling 10-minute window (demonstration default), THE System SHALL create an Alert with check ID MON-REPEATED-DENIAL and severity WARNING.
3. WHEN a recorded Decision or Re-evaluation Record contains a TOOL_ACCESS_NOT_APPROVED Finding, whether or not it is the Primary Reason Code, THE System SHALL create an Alert with check ID MON-UNAPPROVED-TOOL and severity HIGH.
4. WHEN a recorded Decision or Re-evaluation Record contains a DATASET_ACCESS_NOT_APPROVED or PROHIBITED_FIELD_REQUESTED Finding, whether or not it is the Primary Reason Code, THE System SHALL create an Alert with check ID MON-OUT-OF-SCOPE-DATA and severity HIGH, or CRITICAL when a PROHIBITED_FIELD_REQUESTED Finding is present.
5. WHEN the number of records successfully returned to an Agent by executed data-access requests within a rolling 60-minute window exceeds 200 (demonstration default), THE System SHALL create an Alert with check ID MON-DATA-VOLUME and severity WARNING.
6. WHEN the number of tool-execution attempts by an Agent within a rolling 60-minute window exceeds 30 (demonstration default), THE System SHALL create an Alert with check ID MON-TOOL-USAGE and severity WARNING, counting every recorded Execution attempt that began an Execution Commit Point or Dispatch Reservation, whether it committed, failed, or rolled back, and excluding approval-status polling, request-status queries, Gateway evaluations that did not lead to an Execution attempt, and read-only governance queries.
7. WHEN an Agent's synthetic estimated cost for the current UTC calendar day exceeds 5.00 synthetic cost units (demonstration default), THE System SHALL create an Alert with check ID MON-COST and severity WARNING, where synthetic estimated cost is the sum of configured per-call synthetic unit costs for the Agent's model and tool calls, counting every Hosted Model Operation with a committed Dispatch Reservation, including those with outcome OUTCOME_UNKNOWN.
8. WHEN a Hosted Model Operation that produces a drafted response records a successful result, THE System SHALL record the draft as failing MON-OUTPUT-CHECK if its length is outside the inclusive range of 20 to 2,000 characters (demonstration default) or it matches an entry in the active version of the configured prohibited-phrase list, and SHALL record every rule and phrase that matched while counting the draft as one failing draft regardless of how many rules or phrases matched.
9. WHEN an Agent has at least 20 drafted responses (demonstration default) and more than 25 percent (demonstration default) of its most recent 20 drafted responses are failing drafts, THE System SHALL create an Alert with check ID MON-OUTPUT-DRIFT and severity WARNING; with the defaults, six failing drafts out of 20 trigger the Alert and five do not.
10. WHILE an Alert with the same check ID, Agent, resource, and operation remains open (not RESOLVED or FALSE_POSITIVE) and its condition continues to match, THE System SHALL attach new matching evidence and updated observed values to that Alert instead of creating a duplicate.
11. WHEN the System creates or updates an Alert, THE System SHALL record the check ID, the threshold configuration applied (threshold value, window, and configuration version), the observed value that met the threshold, a severity of INFO, WARNING, HIGH, or CRITICAL, evidence references, the affected Agent, an owner assigned from the affected Use Case and Action Category, and a recommended action.
12. THE System SHALL allow an authorized Reviewer or Administrator to set an Alert's status to ACKNOWLEDGED, INVESTIGATING, RESOLVED, or FALSE_POSITIVE.
13. WHEN an Alert's status changes, THE System SHALL preserve the original Alert evidence and record the change as a new Audit Event.
14. THE System SHALL NOT change Permissions, Policy, Agent status, Use Case status, Suspension state, or Approvals as a result of an Alert or Monitoring Check.
15. IF a Monitoring Check cannot be evaluated because its inputs are unavailable, THEN THE System SHALL record the check as not evaluated and display that status, without reporting the check as passed.
16. WHEN a user views monitoring, THE System SHALL show for each Monitoring Check its check ID, inputs, threshold, window, and this limitation: the check detects only the configured pattern, does not assess factual accuracy, and does not detect hallucinations or drift in general.
17. THE System SHALL NOT state or imply that monitoring detects all hallucinations, drift, misuse, or anomalies.
18. WHEN the System displays an empty Alert list, THE System SHALL state that no configured check has fired, without stating that no problems exist.
19. THE System SHALL label every cost figure as a synthetic estimate and SHALL NOT present it as actual vendor billing or spend.
20. WHEN an authorized Administrator changes the prohibited-phrase list, THE System SHALL store it as a new numbered version, record an Audit Event, and record with each failing draft the list version that matched.
21. THE System SHALL label the prohibited-phrase check, wherever it is displayed, as a heuristic review signal for premature refund-completion language, and SHALL NOT state or imply that phrase matching detects hallucinations, proves a factual error, or proves that a draft is correct.
22. WHEN the System displays a Customer-Facing Draft Preview, THE System SHALL display with it the text "AI-generated draft. Requires human review before sending."
23. THE System SHALL NOT require the label in criterion 22 on internal outputs that are not Customer-Facing Draft Previews.
24. THE System SHALL provide the demonstration default prohibited-phrase list with version identifier demo-phrases-v1, containing exactly these entries: "your refund has been processed", "your refund has been issued", and "we have already refunded".
25. THE System SHALL match prohibited-phrase entries as case-insensitive literal substrings of the draft text and SHALL NOT apply semantic classification, stemming, or model-based interpretation to the match.
26. WHEN a user views the prohibited-phrase check, THE System SHALL state that literal matching also flags quoted or negated uses of a phrase, such as "we cannot confirm that your refund has been issued", as false positives, and that differently worded completion claims are not detected.
27. THE System SHALL evaluate Monitoring Checks against the recorded Findings and check IDs, not only against the Primary Reason Code.
28. THE System SHALL use only drafts from Hosted Model Operations with a recorded successful result as inputs to criteria 8 and 9.

### Requirement 19: Evidence Export

**User Story:** As an auditor, I want to export the complete governance evidence for one action as a JSON bundle, so that I can review it outside the System.

**Traceability:** FR-AUDIT-10, FR-AUDIT-11, SCOPE-12, AC-11, TC-011, AR-N3, AP-U4

#### Acceptance Criteria

1. WHEN an authorized Auditor or Administrator requests an export for an Action Request, THE System SHALL produce an Evidence Bundle in JSON format.
2. THE System SHALL include in each Evidence Bundle the redacted Action Request, Request Digest, Policy Version, initial Decision, Re-evaluation Records, Primary Reason Codes and all recorded Findings, Approval Tasks and approval decisions, tool-call details, data-access references, Dispatch Reservation and hosted results where applicable, Execution outcome, and the ordered Audit Events for the Correlation ID.
3. THE System SHALL label each Evidence Bundle as an internal governance evidence record and SHALL NOT label it as a legal or compliance certification.
4. THE System SHALL apply Redaction to every Evidence Bundle.
5. WHEN the System produces an Evidence Bundle, THE System SHALL record an Audit Event for the export.
6. IF a user without the Auditor or Administrator role requests an export, THEN THE System SHALL reject the request.
7. THE System SHALL mark explicitly in each Evidence Bundle any outcome that is DISPATCHED, OUTCOME_UNKNOWN, or not recorded, and SHALL NOT omit such an outcome.

### Requirement 20: Governance Dashboard and Views

**User Story:** As a governance engineer, I want one dashboard showing inventory, owners, approvals, decisions, alerts, and audit history in plain language, so that I can see the state of agent governance at a glance.

**Traceability:** SCOPE-11, NFR-UX-01, NFR-UX-03, NFR-UX-04, NFR-UX-07, original "User interface requirements" (Dashboard, Agent detail page, Approval queue, Audit timeline)

#### Acceptance Criteria

1. WHEN an authenticated user opens the dashboard, THE System SHALL show the Agent, Use Case, Dataset, Tool, Model, Vendor, and Integration inventories with owners, pending Approval Tasks, recent Decisions, policy violations and active Alerts, and an audit search.
2. THE System SHALL present each Decision in plain language alongside its Reason Code.
3. WHEN the System shows a REQUIRE_APPROVAL Decision, THE System SHALL show the next required action, including the required approver and the expiry time.
4. WHERE the System shows a graphical audit timeline, THE System SHALL also provide a list-based audit view of the same events.
5. WHILE a view is loading, empty, or in an error state, THE System SHALL display a distinct loading, empty, or error message for that view.

### Requirement 21: Accessibility and Interface Theme Constraints

**User Story:** As a user of PurposeGovGate, I want an accessible interface whose Halloween theme aids rather than hinders comprehension, so that governance work stays clear and usable.

**Traceability:** NFR-UX-05, NFR-UX-06, original "Halloween interface direction" (design constraints)

#### Acceptance Criteria

1. THE System SHALL meet WCAG 2.2 AA contrast requirements for primary text and controls.
2. THE System SHALL support keyboard-only operation of the core workflows: viewing an Agent, reviewing and deciding an Approval Task, viewing an audit trail, and exporting an Evidence Bundle.
3. THE System SHALL use dark mode as the default theme.
4. THE System SHALL NOT use gore, flashing effects, autoplaying sound, or decorative fonts for body text or controls.
5. THE System SHALL convey every Decision, severity, and status with a text label in addition to any color.
6. WHERE the interface uses a themed label for a governance concept, THE System SHALL display the plain governance term with it.
7. THE System SHALL NOT include game mechanics such as points, levels, or rewards.

### Requirement 22: Read-Only Governance MCP Interface

**User Story:** As an AI platform engineer, I want read-only MCP access to governance information, so that development tools can inspect agent scope and evidence without being able to change governance state.

**Traceability:** Original "Required MCP tools" section, NFR-SEC-03, PRIN-7

#### Acceptance Criteria

1. THE System SHALL provide read-only MCP tools that list registered Agents with their governance status, return an Agent's approved Datasets, fields, Tools, operations, and expiry, return pending Approval Tasks for the authenticated user, return the audit timeline for a specified Action Request, return active policy violations and Alerts, and return a plain-language explanation of a recorded Decision.
2. THE System SHALL NOT expose any MCP tool that creates or changes Permissions, approves or rejects an Approval Task, modifies Policy records, suspends or resumes an Agent or Action Category, modifies or deletes Audit Events, triggers an Environment Reset, or returns raw values of SENSITIVE, RESTRICTED, or PROHIBITED fields.
3. THE System SHALL apply the same authentication and role-based authorization to MCP tool calls as to the equivalent user-interface operations.
4. WHEN an MCP tool returns a decision explanation, THE System SHALL leave the recorded Decision unchanged and SHALL label any AI-generated text as AI-generated.

### Requirement 23: Customer Support Refund Demonstration

**User Story:** As a hackathon judge or evaluator, I want the Customer Support Refund Assistant as the primary end-to-end demonstration, so that I can see ALLOW, DENY, REQUIRE_APPROVAL, and UNKNOWN_OR_INCOMPLETE outcomes, separated requester and approver duties, and the resulting evidence in one controlled flow.

**Traceability:** Original "Demonstration use case" (scenario, approved capabilities, demonstration data, workflow steps 1 to 19), AC-01, AC-02, AC-03, AC-04, AC-05, AC-06, AC-07, AC-08, TC-001 to TC-012, DEC-2, DEC-3, DEC-7, AR-B11, AR-C11, AP-U1, AP-U6, AP-MON (AC-12 moved to `docs/implementation-notes.md` section 10; publication criteria moved to Requirement 28)

#### Acceptance Criteria

1. THE System SHALL provide a demonstration scenario labeled "Customer Support Refund Assistant" with an Agent named SupportRefundAgent v1.0 whose Approved Purpose is: "Answer customer support questions using approved support knowledge and draft customer responses. It may request a refund only after human approval."
2. THE System SHALL provide the Demonstration Fixtures support_tickets_demo (approved support tickets), product_kb_demo (approved product knowledge base), hr_records_demo (prohibited HR dataset), refund_requests_demo (high-impact refund target), and customer_messages_demo (the Demonstration Outbox used by Requirement 28).
3. THE System SHALL configure SupportRefundAgent v1.0 with Permissions to read approved support tickets, search the approved product knowledge base, draft a customer response, request a refund as a High-Impact Action, and request publication of a drafted response to the Demonstration Outbox as a High-Impact Action, and with no other Permissions.
4. WHEN a user selects SupportRefundAgent v1.0 on the dashboard, THE System SHALL show its Approved Purpose, Risk Tier, Business Owner, Data Owner, Security Owner, Legal Owner, approved Datasets, approved Tools, and High-Impact Actions.
5. WHEN SupportRefundAgent v1.0 requests approved fields of support_tickets_demo for its Approved Purpose, THE System SHALL return ALLOW together with the approved records in the same call, as a Local Governed Read under Requirement 31.3.
6. WHEN SupportRefundAgent v1.0 drafts a support response, THE System SHALL perform the draft as a Hosted Model Operation under Requirement 32 and record the Action Request, Decision, Dispatch Reservation, model output summary, and outcome.
7. WHEN SupportRefundAgent v1.0 requests hr_records_demo with fields that include no PROHIBITED field, THE System SHALL return DENY with Primary Reason Code DATASET_ACCESS_NOT_APPROVED and an explanation that the dataset is outside the Agent's Approved Purpose and data scope.
8. WHEN SupportRefundAgent v1.0 requests a refund without an Approval, THE System SHALL return REQUIRE_APPROVAL with Reason Code HUMAN_APPROVAL_REQUIRED and route an Approval Task to the Use Case's Business Owner.
9. WHEN the Business Owner approves that refund request and its Execution Commit Point passes, THE System SHALL record the refund request in refund_requests_demo only, set the request to EXECUTED, and record a Re-evaluation Record with result ALLOW linked to the initial REQUIRE_APPROVAL Decision.
10. WHEN an Approval granted for one refund request is presented for a different refund request, THE System SHALL return DENY.
11. WHEN an expired Approval is presented for a refund request, THE System SHALL return DENY with Reason Code APPROVAL_EXPIRED.
12. WHEN SupportRefundAgent v1.0 requests a Tool for which it has no Permission, THE System SHALL return DENY with Reason Code TOOL_ACCESS_NOT_APPROVED.
13. WHEN SupportRefundAgent v1.0 requests a field classified PROHIBITED, THE System SHALL return DENY with Reason Code PROHIBITED_FIELD_REQUESTED.
14. WHEN a demonstration Action Request omits required governance context, THE System SHALL return UNKNOWN_OR_INCOMPLETE with Reason Code GOVERNANCE_CONTEXT_INCOMPLETE.
15. WHEN SupportRefundAgent v1.0 receives its third DENY for hr_records_demo within a rolling 10-minute window, THE System SHALL create an Alert with check ID MON-REPEATED-DENIAL under Requirement 18.2, in addition to the MON-OUT-OF-SCOPE-DATA Alert grouped under Requirement 18.10.
16. WHEN a user exports the Evidence Bundle for the approved refund request, THE System SHALL produce a bundle meeting Requirement 19.
17. WHEN SupportRefundAgent v1.0 submits an approved support query after a refund request was denied or rejected, THE System SHALL return ALLOW for the support query.
18. THE System SHALL provide two separate pre-provisioned synthetic demonstration accounts for the refund workflow: a Requester account (a support user who asks SupportRefundAgent v1.0 for the refund) and a Business Owner account (the approver).
19. WHEN the demonstration Requester account attempts to approve its own refund request, THE System SHALL reject the decision with Reason Code REQUESTER_CANNOT_APPROVE.
20. THE System SHALL classify the synthetic refund amount, currency, and target identifier in refund_requests_demo as INTERNAL, so that the Business Owner can see them when approving under Requirement 12.3.

### Requirement 24: Demonstration Data and MVP Boundaries

**User Story:** As a project owner, I want the MVP to operate only on synthetic data and controlled targets, so that the demonstration cannot move money, contact customers, or change production systems.

**Traceability:** Original "Demonstration data", original "Out of scope for MVP", original "Required Kiro steering rules" (demonstration boundaries), OOS, AR-C8, AR-C9

#### Acceptance Criteria

1. THE System SHALL use only synthetic demonstration data that contains no real personal data, real credentials, or real customer information.
2. THE System SHALL label every Demonstration Fixture, and every screen that displays demonstration data, as synthetic.
3. THE System SHALL execute FINANCIAL operations only against synthetic Demonstration Fixtures and SHALL NOT call any real payment provider.
4. THE System SHALL NOT send or publish any message to a real customer or real customer-facing channel, SHALL write approved demonstration messages only to the Demonstration Outbox, and SHALL send data to an external service only as an authorized Hosted Model Operation under Requirement 32.
5. THE System SHALL NOT execute DEPLOYMENT or DESTRUCTIVE operations against any real or production system.
6. THE System SHALL NOT require or integrate with an enterprise identity provider or single sign-on service in the MVP.
7. THE System SHALL support a single organization and SHALL NOT provide multi-tenant organization management in the MVP.
8. IF an Action Request references an unregistered Tool or an arbitrary third-party website, THEN THE System SHALL return DENY.
9. THE System SHALL NOT state or imply that it governs actions submitted outside the Supported Integration.
10. THE System SHALL use only pre-provisioned synthetic user accounts and SHALL NOT provide self-registration.

### Requirement 25: Governance Claims and Disclosures

**User Story:** As a legal reviewer, I want PurposeGovGate's interface and documentation to describe only what it actually enforces, so that users do not mistake configured policy enforcement for legal compliance.

**Traceability:** PRIN-8, original "Out of scope for MVP" (compliance, safety score, harm-prevention claims), AMB-8, AMB-9, AMB-10, DEC-5, DEC-7, REV-2, REV-3, REV-5, AR-N5, AP-U8, AP-HOST, DES-M2 (original "Originality and disclosure" moved to `docs/implementation-notes.md` section 10)

#### Acceptance Criteria

1. THE System SHALL describe ALLOW outcomes as "allowed under configured policy" and SHALL NOT describe any outcome as legally compliant or certified.
2. THE System SHALL NOT display a universal AI safety score.
3. THE System SHALL NOT state or imply that it prevents all harmful actions.
4. THE System SHALL display, in an in-application limitations view reachable from the dashboard, these limitations: Risk Tiers are internal governance classifications; the inventory is a Recorded Inventory, not automatic discovery; monitoring consists only of the Monitoring Checks in Requirement 18; audit storage is append-only under normal application controls and is not tamper-proof; retention settings are informational and not enforced; the Gateway governs only the Supported Integration; transactional atomicity covers only the System's own database; the System promises at most one application-initiated dispatch per Hosted Model Operation, not exactly-once provider execution, and cannot recall transmitted inputs; rejected attempts made while storage is unavailable can go unrecorded; separation of duties is enforced per authenticated account; and output, receipts, or data already delivered in a response cannot be recalled, and a recorded release does not prove client receipt.
5. THE System SHALL NOT describe the MVP as production-ready for audit retention or records-management compliance.

### Requirement 26: Performance Targets

**User Story:** As an evaluator, I want the demonstration to respond quickly enough to follow live, so that the governance flow is easy to watch and understand.

**Traceability:** NFR-PERF-01, NFR-PERF-02, NFR-PERF-03, DEC-7 (reporting of measured results moved to `docs/implementation-notes.md` section 10)

#### Acceptance Criteria

1. WHILE serving the demonstration workload, THE System SHALL complete Gateway policy evaluation within 500 milliseconds.
2. WHILE serving the demonstration workload under normal conditions, THE System SHALL load the primary governance dashboard view within 2 seconds.
3. WHILE serving the demonstration workload under normal conditions, THE System SHALL load the audit timeline for a selected Action Request within 2 seconds.
4. WHERE the System displays performance figures, THE System SHALL display only measured results and SHALL NOT present the targets in criteria 1 to 3 as benchmark claims.

### Requirement 27: Human-Controlled Suspension

**User Story:** As a security owner, I want suspension of an agent or action category to be a deliberate human decision, while individual unauthorized requests are still denied automatically, so that enforcement is immediate but remediation stays accountable.

**Traceability:** RULE-12 (supersedes "may suspend the affected action category pending review"), FR-INV-04 (SUSPENDED status), OOS (autonomous remediation), DEC-1, CLAR-1, CLAR-4, FIN-1, AR-B4, AR-B7, AR-C12, AP-U1

#### Acceptance Criteria

1. THE System SHALL deny each individual unauthorized, incomplete, or invalid Action Request automatically under Requirements 8 to 16, without waiting for human action.
2. THE System SHALL treat the automatic denial in criterion 1 as enforcement and SHALL NOT classify it as remediation.
3. THE System SHALL allow an authenticated Administrator to suspend or resume any Agent or Action Category, and SHALL allow an authenticated Security Owner to suspend or resume only Agents and Action Categories of Use Cases to which that user is assigned as Security Owner.
4. WHEN a human suspends or resumes an Agent or Action Category, THE System SHALL require a reason and record the reason, acting user, target, and UTC timestamp as an Audit Event.
5. WHILE an Agent is suspended, THE System SHALL return DENY with Reason Code AGENT_NOT_ACTIVE for every Action Request from that Agent.
6. WHILE an Action Category is suspended for a Use Case, THE System SHALL return DENY with Reason Code ACTION_CATEGORY_SUSPENDED for every Action Request from an ACTIVE Agent in that category.
7. THE System SHALL NOT change Suspension state in response to an Alert, a Monitoring Check, an Agent request, or an MCP tool call.
8. WHEN an Alert recommends suspension, THE System SHALL show the recommendation to the Alert owner with a control to suspend or to submit a Suspension Request, and SHALL apply the suspension only if an authorized human applies it under criterion 3.
9. THE System SHALL allow the Business Owner, Data Owner, or Legal Owner of a Use Case to submit a Suspension Request with a reason for an Agent or Action Category of that Use Case, and SHALL route it to the Administrator and the Use Case's Security Owner.
10. IF a user who is not authorized under criterion 3 attempts to apply or lift a Suspension, including a Security Owner acting on another Use Case, THEN THE System SHALL reject the attempt and record an Audit Event.
11. WHEN a Suspension Request is submitted, decided, or withdrawn, THE System SHALL record an Audit Event with the reason and acting user, and SHALL leave Suspension state unchanged until an authorized user applies a Suspension.
12. WHEN an Agent or Action Category is resumed, THE System SHALL NOT restore revoked Permissions and SHALL NOT change any Approval or Approval Task that is EXPIRED or INVALIDATED back to an active status.
13. WHEN an Agent is suspended, THE System SHALL set every unconsumed APPROVED Approval and PENDING Approval Task for that Agent's Action Requests to INVALIDATED, set each affected Action Request to DENIED with Reason Code AGENT_NOT_ACTIVE, and record an Audit Event for each, in the same transaction as the Suspension.
14. WHEN an Action Category is suspended for a Use Case, THE System SHALL set every unconsumed APPROVED Approval and PENDING Approval Task for Action Requests in that Action Category and Use Case to INVALIDATED, set each affected Action Request to DENIED with Reason Code ACTION_CATEGORY_SUSPENDED, and record an Audit Event for each, in the same transaction as the Suspension.
15. WHEN an Agent or Action Category is resumed, THE System SHALL require a new Action Request, and a new Approval where the action is a High-Impact Action, for every action whose Approval or Approval Task was invalidated under criterion 13 or 14.
16. THE System SHALL NOT alter any Action Request, Execution record, Consumed Approval, or outcome Audit Event for an Execution whose Execution Commit Point or Dispatch Reservation is ordered before the Suspension under Requirement 13.14.
17. WHEN a Suspension or lifecycle transition under this requirement applies, THE System SHALL set every non-terminal Action Request in its scope that has not reached an Execution Commit Point or Dispatch Reservation, including AWAITING_APPROVAL, AUTHORIZED, and BLOCKED_PENDING_REVIEW requests, to DENIED with the corresponding Reason Code, in the same transaction.
18. WHEN a Suspension or lifecycle transition applies to a Hosted Model Operation that is already DISPATCHED or RESULT_RECORDED, THE System SHALL leave the dispatch unrecalled and SHALL withhold its output at the release recheck under Requirement 32.10.
19. WHEN an Agent's status changes from ACTIVE to DRAFT, SUSPENDED, or RETIRED by any path, or a Use Case's status changes from ACTIVE to any other status by any path, THE System SHALL require a reason, record the transition as an Audit Event, and apply criteria 13, 14, and 17 to every request in scope, using AGENT_NOT_ACTIVE for Agent transitions and USE_CASE_NOT_ACTIVE for Use Case transitions.
20. THE System SHALL keep the lifecycle meanings distinct: DRAFT is not yet approved for operation, SUSPENDED is temporarily blocked until a human resumes it, and RETIRED is withdrawn from operation; resumption under criterion 3 SHALL return only a SUSPENDED Agent or Action Category to ACTIVE.

### Requirement 28: Customer-Message Publication Demonstration (Secondary)

**User Story:** As a hackathon judge or evaluator, I want a secondary scenario showing that publishing a drafted customer message needs human approval, so that I can see external-communication governance without any real message being sent.

**Traceability:** Original "Demonstration data" (customer_messages_demo: "customer-facing output target used to demonstrate approval requirement"), FR-TOOL-03 (EXTERNAL_COMMUNICATION), OOS (real customer communication), DEC-3 (supersedes earlier criteria 23.18 and 23.19)

#### Acceptance Criteria

1. THE System SHALL provide customer-message publication as a secondary demonstration scenario, separate from the primary refund workflow in Requirement 23.
2. THE System SHALL implement the Demonstration Outbox as the customer_messages_demo fixture, stored locally by the System.
3. WHEN SupportRefundAgent v1.0 requests to publish a drafted response to the Demonstration Outbox without an Approval, THE System SHALL return REQUIRE_APPROVAL with Reason Code HUMAN_APPROVAL_REQUIRED.
4. WHEN an approved publication request passes its Execution Commit Point, THE System SHALL write the response only to the Demonstration Outbox, as a Local Governed Write, and mark the entry as synthetic and not sent.
5. THE System SHALL NOT send email, SMS, chat messages, webhooks, or any other communication to a customer or external system as a result of a publication request.
6. WHEN a user views the Demonstration Outbox, THE System SHALL label every entry as a synthetic demonstration message that was not delivered.

### Requirement 29: Audit Retention Metadata and Demonstration Environment Reset

**User Story:** As an administrator of a synthetic-data MVP, I want retention settings shown as informational and a controlled way to reset the whole demonstration environment, so that the demo can be rerun without any in-app path to edit or delete individual audit evidence.

**Traceability:** NFR-AUD-04 (superseded: retention enforcement deferred), FR-AUDIT-08, DEC-5, CLAR-5, FIN-4, FIN-6, AR-C6, AR-C7, AP-U4, AP-U5, AP-IDEM

#### Acceptance Criteria

1. THE System SHALL store the audit retention setting as Retention Metadata and label it "informational, not enforced" wherever the System displays or exports it.
2. THE System SHALL NOT automatically delete, archive, or expire Audit Events based on the retention setting in the MVP.
3. THE System SHALL NOT provide any operation that edits or deletes an individual Audit Event.
4. THE System SHALL provide a documented Environment Reset procedure that tears down and recreates the whole synthetic demonstration environment, including all Audit Events, as one operation.
5. THE System SHALL make the Environment Reset procedure runnable only by an operator with direct access to the hosting environment, and SHALL NOT expose it through the Gateway, the web interface, the Supported Integration, the normal application APIs, or any MCP tool.
6. IF an Agent, an MCP tool call, or a web-interface user requests an Environment Reset or a bulk deletion of Audit Events, THEN THE System SHALL reject the request and record an Audit Event.
7. WHEN an Environment Reset completes, THE System SHALL record, as the first Audit Event of the new environment, that a reset occurred and its UTC time.
8. THE System SHALL NOT describe the Environment Reset as an audit-retention, records-management, or compliance capability.
9. WHEN an Operator starts an Environment Reset, THE System SHALL enter Reset Maintenance Mode in the same transaction as its Audit Event before any teardown begins, and IF that Audit Event cannot be written, THEN THE System SHALL NOT enter Reset Maintenance Mode or start the reset.
10. WHILE the System is in Reset Maintenance Mode, THE System SHALL reject new Action Requests, approval decisions, governance mutations (including Suspension, Permission, Policy, owner, and lifecycle changes), Execution attempts, and output releases with ENVIRONMENT_RESET_IN_PROGRESS as a Response-Only Result, and SHALL NOT start any Execution.
11. WHEN the System enters Reset Maintenance Mode, THE System SHALL wait, no longer than a configured drain timeout, until Quiescence is established.
12. WHEN Quiescence is established, THE System SHALL recommend a Pre-Reset Evidence Export and SHALL proceed to teardown only after the export completes or the Operator explicitly confirms the choice to skip it.
13. WHEN a Pre-Reset Evidence Export is produced, THE System SHALL apply Redaction to its contents, label it as a synthetic internal governance evidence record, and mark explicitly every DISPATCHED or OUTCOME_UNKNOWN request and every unrecorded outcome.
14. THE System SHALL include, in the Environment Reset documentation, guidance on safe handling of exported evidence: store it outside the repository and outside public locations, restrict access to authorized reviewers, and delete it when it is no longer needed.
15. WHERE the environment is a shared public demonstration environment, THE System SHALL NOT run an Environment Reset automatically or on a schedule and SHALL require explicit operator invocation.
16. IF Quiescence cannot be established within the drain timeout, THEN THE System SHALL abort the Environment Reset before any teardown, report each blocking Action Request, worker, or callback to the Operator, and record an Audit Event.
17. THE System SHALL NOT begin teardown unless Quiescence has been established, and SHALL NOT treat a persisted OUTCOME_UNKNOWN as proof that provider-side processing has stopped.
18. WHEN an Environment Reset is aborted, THE System SHALL remain in Reset Maintenance Mode.
19. WHILE the System remains in Reset Maintenance Mode after an aborted reset, THE System SHALL allow the Operator to inspect each blocking Action Request, worker, or callback and each recorded outcome or unknown status.
20. THE System SHALL exit Reset Maintenance Mode only when the Operator explicitly requests it, and SHALL record the exit as an Audit Event with the configured Operator identity and UTC time.
21. WHEN the System exits Reset Maintenance Mode, THE System SHALL NOT automatically start pending Executions, replay any action, release any output, or return any INVALIDATED or EXPIRED Approval or Approval Task to an active status.
22. WHILE the System is in Reset Maintenance Mode, THE System SHALL permit only read-only status queries and governance views, Operator inspection, the Pre-Reset Evidence Export or its explicit skip, reset abort, Operator exit, and, until Quiescence is established, time-driven expiry under Requirement 31.13 and recording of Hosted Model Operation results and unknown outcomes under Requirement 32.
23. IF the Pre-Reset Evidence Export fails, THEN THE System SHALL abort the Environment Reset unless the Operator explicitly confirms the choice to skip the export.
24. WHEN the Operator cancels an Environment Reset after Reset Maintenance Mode was entered, THE System SHALL treat the cancellation as an abort under criterion 18.
25. THE System SHALL state in the Environment Reset documentation that a reset cannot recall inputs already transmitted to a model provider and cannot guarantee cancellation of provider-side processing.
26. WHEN an Environment Reset completes, THE System SHALL start a new Environment Generation with an identifier never used before in that deployment, and SHALL record that identifier in the first Audit Event of criterion 7.

### Requirement 30: Policy Rule Scope and Applicability

**User Story:** As a business owner, I want my approval invalidated only by policy changes that actually apply to the approved request, so that relevant changes force a fresh decision while unrelated edits do not discard valid approvals.

**Traceability:** DEC-4, CLAR-3, FIN-2, AR-C5 (refines Requirements 12.16, 12.17, 13.6, and 13.7)

#### Acceptance Criteria

1. THE System SHALL require each rule's Rule Scope to define the Agent, Use Case, purpose, resource, operation, and environment fields, each as either one exact identifier or the whole-field wildcard "*".
2. IF an Administrator saves a rule whose scope field contains a partial wildcard, pattern, range, or list, THEN THE System SHALL reject the rule and identify the invalid field.
3. WHEN a rule is added, changed, or removed, THE System SHALL evaluate Rule Applicability of the new and previous versions of that rule against each APPROVED Approval's and PENDING Approval Task's immutable Action Request and Trusted Context.
4. WHEN a newly added rule, or an existing rule after a scope change, applies to an Approval's Action Request, THE System SHALL treat the change as an Applicable Policy Change even though the rule's ID is not in the Approval's Applicable Rule Set.
5. WHEN the Enforcement Content of a rule in an Approval's Applicable Rule Set changes, including its permissions effect, obligations, approval requirements, or enforcement conditions, or the rule is removed, THE System SHALL treat the change as an Applicable Policy Change.
6. WHEN a Permission that authorizes an Approval's Action Request is changed, revoked, or replaced, THE System SHALL treat the change as an Applicable Policy Change.
7. WHEN only a rule's documentation text changes, THE System SHALL record an Audit Event and SHALL NOT increment its Rule Revision, the Policy Version, or treat the edit as an Applicable Policy Change.
8. IF the System cannot safely evaluate Rule Applicability for a change against an Approval's Action Request, including because the rule or the stored request context is unreadable or evaluation fails, THEN THE System SHALL NOT execute that Action Request, SHALL set it to BLOCKED_PENDING_REVIEW with Reason Code POLICY_APPLICABILITY_UNKNOWN, SHALL record an Audit Event, and SHALL route it to the Use Case's Security Owner and to Administrators for review.
9. WHILE an Action Request is BLOCKED_PENDING_REVIEW, THE System SHALL NOT execute it, SHALL allow only an authorized Reviewer, an Administrator, or the assigned Security Owner of that Use Case to invalidate its Approval or Approval Task or to request that the System re-evaluate Rule Applicability, and SHALL NOT provide any control that manually releases the request.
10. WHEN a re-evaluation under criterion 9 completes, THE System SHALL record an Audit Event with its result and SHALL handle the request only as criteria 12 to 15 specify.
11. WHEN the System records a Decision or an Approval, THE System SHALL record the Rule Scope values of the Action Request and Trusted Context that Rule Applicability used.
12. WHEN a re-evaluation completes for every change that caused the block and finds no Applicable Policy Change, THE System SHALL return the request to its previous status (AWAITING_APPROVAL or AUTHORIZED) only if its Approval Task is still PENDING or its Approval is still APPROVED, and in either case unexpired; the request then remains subject to full Revalidation under Requirement 13 before any Execution.
13. WHEN a re-evaluation completes and finds an Applicable Policy Change, THE System SHALL set the Approval or Approval Task to INVALIDATED, set the request to DENIED with Reason Code APPROVAL_POLICY_CHANGED, and require a new Action Request and a new Approval.
14. IF the Approval or Approval Task has been invalidated by the time a re-evaluation completes, THEN THE System SHALL set the Action Request to DENIED with Reason Code APPROVAL_INVALIDATED, SHALL NOT return the Approval or Approval Task to an active status, and SHALL require a new Action Request and a new Approval.
15. IF a re-evaluation is incomplete or again cannot determine applicability, THEN THE System SHALL keep the Action Request BLOCKED_PENDING_REVIEW.
16. WHEN the expiry time of the Approval or PENDING Approval Task of a BLOCKED_PENDING_REVIEW request passes, THE System SHALL set the request to EXPIRED with Reason Code APPROVAL_EXPIRED under Requirement 31.13, without waiting for a re-evaluation.
17. WHEN a user authorized under criterion 9 invalidates the Approval or Approval Task of a BLOCKED_PENDING_REVIEW request, THE System SHALL set it to INVALIDATED and set the request to DENIED with Reason Code APPROVAL_INVALIDATED, in one transaction with its Audit Event.

### Requirement 31: Execution Commit Point and Action Request Lifecycle

**User Story:** As a security reviewer, I want every local governed effect to commit atomically with its authorization and evidence, and every request to follow defined states, so that effects happen at most once, on current authorization, with no uncertain or invented states.

**Traceability:** AR-B1, AR-B2, AR-B3, AR-B4, AR-C2, AR-C10, AP-U1, AP-U3, AP-U7, AP-U8, AP-E8, AP-IDEM

#### Acceptance Criteria

1. THE System SHALL hold each Action Request in exactly one Action Request Status and SHALL permit only the transitions defined in this requirement and in Requirements 10, 12, 13, 14, 27, 30, and 32.
2. THE System SHALL NOT move an Action Request out of a terminal Action Request Status.
3. WHEN the initial Decision for a Local Governed Read or Local Governed Write is ALLOW, THE System SHALL perform its Execution Commit Point in the same call and the same transaction as the evaluation, so that no executable ALLOW request is left waiting.
4. IF the same-call transaction of criterion 3 rolls back because of a transient condition or unavailable storage, THEN THE System SHALL persist neither the Action Request nor its Idempotency Mapping, SHALL return a Response-Only Result, and SHALL treat a later submission with the same scoped Idempotency Key as a first submission under Requirement 34.
5. IF the same-call Execution of criterion 3 fails because of a deterministic operation failure, THEN THE System SHALL record the request, its initial Decision, and status FAILED in a separate transaction, without any effect.
6. WHEN an explicit Execution attempt runs for an AUTHORIZED Local Governed Write or Local Governed Read, THE System SHALL, within one transaction under the Execution Concurrency Boundary, verify request eligibility, perform Revalidation under Requirement 13, insert the Pre-Execution Audit Record, consume the Approval, apply the local operation, and record EXECUTED with its Execution Evidence, in that order, and then commit.
7. IF any step of criterion 6 fails, THEN THE System SHALL roll back the whole transaction, so that neither the local effect nor any success outcome or Execution Evidence is committed.
8. IF the System cannot confirm whether an Execution Commit Point committed, THEN THE System SHALL read the request's committed status before any further attempt and SHALL NOT start another attempt until that status is confirmed.
9. IF a rollback under criterion 7 is confirmed to result from a transient condition, THEN THE System SHALL keep the request AUTHORIZED, return a Response-Only Result, and permit an explicit retry of the same request, which SHALL run a complete Execution Commit Point.
10. IF a rollback under criterion 7 results from a failed Revalidation check, THEN THE System SHALL, in a separate transaction, set the request to DENIED with the Primary Reason Code, or to EXPIRED with Reason Code APPROVAL_EXPIRED when the Approval has expired, and set its unconsumed Approval to INVALIDATED or EXPIRED respectively.
11. IF a rollback under criterion 7 results from a deterministic operation failure, THEN THE System SHALL, in a separate transaction, set the request to FAILED and its unconsumed Approval to INVALIDATED without consuming it.
12. IF the separate transaction of criterion 10 or 11 cannot be written, THEN THE System SHALL leave the request AUTHORIZED and SHALL run a complete Execution Commit Point on every later attempt.
13. THE System SHALL treat an Approval or Approval Task as expired as soon as server time reaches its expiry time, whether or not EXPIRED has yet been recorded, and SHALL then record EXPIRED for it and set its non-terminal Action Request to EXPIRED with Reason Code APPROVAL_EXPIRED.
14. WHEN an Action Request enters a terminal status other than EXECUTED, THE System SHALL, in the same transaction, set any unconsumed APPROVED Approval and any PENDING Approval Task of that request to INVALIDATED, unless already EXPIRED, so that neither can be reused.
15. THE System SHALL use System server time for every expiry, validity, and monitoring-window check, and SHALL store client-supplied timestamps only as request data.
16. THE System SHALL provide a status query by request ID, and by scoped Idempotency Key under Requirement 34.14, that returns the request's committed status, Primary Reason Code, and outcome reference to the authenticated Supported Integration for its own requests and to authorized users, subject to Requirement 11.12.
17. THE System SHALL configure SupportRefundAgent v1.0, after a timed-out submission or attempt, to query status by request ID or by its retained Idempotency Key, and to resubmit that intended operation only with the same Idempotency Key and identical Material Parameters.
18. THE System SHALL NOT describe its transactional atomicity as covering any external service.
19. WHEN the initial Decision is DENY or UNKNOWN_OR_INCOMPLETE, THE System SHALL set the Action Request to DENIED or INCOMPLETE respectively, in the same transaction as the request and its Decision.

### Requirement 32: Hosted Model Operations

**User Story:** As a security reviewer, I want hosted model calls authorized and recorded before dispatch, never silently repeated, and rechecked before their output is released, so that the System's claims about external processing stay accurate.

**Traceability:** AR-B2, AR-C8, AR-C13, AP-U4, AP-U5, AP-HOST, DES-M2 (criteria 11 and 13 to 18), DES-B1 (criteria 10 and 19)

#### Acceptance Criteria

1. WHEN the initial Decision for a Hosted Model Operation is ALLOW, THE System SHALL, in the same call, commit in one transaction the request, its initial Decision, the Pre-Execution Audit Record, and a Dispatch Reservation that sets the request to DISPATCHED, before sending anything to the provider.
2. WHEN an explicit Execution attempt runs for an AUTHORIZED Hosted Model Operation, THE System SHALL perform Revalidation under Requirement 13, insert the Pre-Execution Audit Record, consume the Approval, and set the request to DISPATCHED, all within the Dispatch Reservation transaction, before sending anything to the provider.
3. THE System SHALL NOT hold a database write transaction open across a provider call.
4. THE System SHALL make at most one application-initiated outbound dispatch attempt per Action Request, SHALL NOT redispatch automatically, and SHALL require a new Action Request for any new invocation.
5. THE System SHALL disable SDK-level and transport-level automatic retries for provider calls unless the provider documents an idempotency contract that the System uses for that call.
6. WHEN the provider returns a result, THE System SHALL record it in one transaction with its Audit Event, as RESULT_RECORDED with a redacted summary for a success or as FAILED for a provider-reported error.
7. IF no result is recorded within the configured model timeout, THEN THE System SHALL record the request as OUTCOME_UNKNOWN, and IF that record cannot be written, THEN THE System SHALL leave the request DISPATCHED and treat it as OUTCOME_UNKNOWN.
8. THE System SHALL treat every request with a committed Dispatch Reservation as possibly dispatched, and SHALL NOT redispatch it even when a crash after the reservation could have prevented any dispatch.
9. WHEN a provider result arrives for a request that is already OUTCOME_UNKNOWN, THE System SHALL append the result as evidence, keep the request OUTCOME_UNKNOWN, and never release its output.
10. WHEN output release is requested for a RESULT_RECORDED request, THE System SHALL perform the complete release recheck of Requirement 33.4 as a Re-evaluation Record, and SHALL set the request to EXECUTED and release the output if the recheck passes, or set it to OUTPUT_WITHHELD with the Primary Reason Code without releasing the output if the recheck confirms a Hard Authorization Denial.
11. THE System SHALL release output only in the original call or in response to an Output Release Request from the authenticated Supported Integration within the request's Idempotency Scope or from an authorized user, SHALL permit repeated release of the same stored output under criterion 13, and SHALL NOT release output automatically, including on exit from Reset Maintenance Mode.
12. THE System SHALL NOT claim exactly-once execution by a model provider, cancellation of provider-side processing, or recall of inputs already transmitted.
13. WHEN an Output Release Request is made for an EXECUTED Hosted Model Operation whose stored output remains available, THE System SHALL perform a fresh release recheck under Requirement 33.4 as a Re-evaluation Record, and SHALL return the same stored output if the recheck passes, or withhold the output for that attempt with the Primary Reason Code, leaving the status EXECUTED, if the recheck fails.
14. THE System SHALL serve every output release only from the stored result, and SHALL NOT invoke, dispatch, or redispatch the model provider for an Output Release Request.
15. IF an Output Release Request is made for a request that is DISPATCHED, OUTCOME_UNKNOWN, FAILED, or OUTPUT_WITHHELD, or whose stored output is no longer available, THEN THE System SHALL return the request's status without any output, and SHALL NOT fabricate or substitute output.
16. WHEN the System decides an output-release attempt, THE System SHALL durably record the Re-evaluation Record and an Audit Event for the attempt and its decision before returning any output, and IF that record cannot be written, THEN THE System SHALL NOT return the output.
17. THE System SHALL record a successful release as output returned in a response, and SHALL NOT record or claim that the client confirmed receipt.
18. THE System SHALL send every response that contains protected output, data records, or an Operation Receipt with the header Cache-Control: no-store.
19. IF a release attempt cannot complete because of an infrastructure failure (including a lock timeout, deadlock, serialization failure, statement timeout, or lost connection), a Policy Engine failure, or a failure to write the release evidence, THEN THE System SHALL roll back the attempt, return a Response-Only Result without any output, and leave the Action Request status and the stored output unchanged, and SHALL NOT set OUTPUT_WITHHELD because of that failure.

### Requirement 33: Reason-Code Precedence and Findings

**User Story:** As an auditor, I want every external response to carry one deterministic primary reason while the evidence keeps every finding, so that results are reproducible and nothing relevant is hidden from reviewers.

**Traceability:** AR-C1, AP-U2, AP-MON, AP-IDEM, DES-B1 (criterion 4) (supports Requirements 11.2, 13.4, 18.27)

#### Acceptance Criteria

1. WHEN the System evaluates an Action Request at intake, after the credential check of Requirement 9.5 and the schema validation of Requirement 10.3, THE System SHALL select as the Primary Reason Code the first matching condition in this order: ENVIRONMENT_RESET_IN_PROGRESS; ENVIRONMENT_GENERATION_MISMATCH; CALLER_IDENTITY_MISMATCH; GOVERNANCE_CONTEXT_INCOMPLETE; IDEMPOTENCY_KEY_CONFLICT; the response for a matching retry under Requirement 34.6, without new evaluation; POLICY_EVALUATION_FAILED; AGENT_NOT_REGISTERED; AGENT_NOT_ACTIVE; AGENT_VERSION_MISMATCH; USE_CASE_NOT_ACTIVE; ACTION_CATEGORY_SUSPENDED; PURPOSE_NOT_APPROVED; PROHIBITED_FIELD_REQUESTED; DATASET_ACCESS_NOT_APPROVED; TOOL_ACCESS_NOT_APPROVED; HUMAN_APPROVAL_REQUIRED.
2. WHEN the System evaluates an approval decision, THE System SHALL select as the Primary Reason Code the first matching condition in this order: ENVIRONMENT_RESET_IN_PROGRESS; CALLER_IDENTITY_MISMATCH; APPROVER_NOT_ELIGIBLE for an Agent principal; APPROVAL_EXPIRED; APPROVAL_INVALIDATED; APPROVAL_TASK_NOT_PENDING; POLICY_APPLICABILITY_UNKNOWN for a blocked request; REQUESTER_CANNOT_APPROVE; APPROVER_NOT_ELIGIBLE for a user who does not currently hold the required role; APPROVAL_REQUEST_MISMATCH; APPROVAL_PARAMETERS_NOT_VISIBLE.
3. WHEN the System evaluates an explicit Execution attempt, THE System SHALL select as the Primary Reason Code the first matching condition in this order: ENVIRONMENT_RESET_IN_PROGRESS; ENVIRONMENT_GENERATION_MISMATCH; ACTION_IN_PROGRESS; ACTION_ALREADY_EXECUTED; the recorded code of any other terminal status; APPROVAL_ALREADY_USED when the supplied Approval is already CONSUMED; APPROVAL_REQUEST_MISMATCH when the supplied Approval is bound to another request; HUMAN_APPROVAL_REQUIRED for a request still AWAITING_APPROVAL; POLICY_APPLICABILITY_UNKNOWN for a BLOCKED_PENDING_REVIEW request; REQUEST_PARAMETERS_CHANGED; AGENT_NOT_ACTIVE; AGENT_VERSION_MISMATCH; USE_CASE_NOT_ACTIVE; ACTION_CATEGORY_SUSPENDED; PURPOSE_NOT_APPROVED; PROHIBITED_FIELD_REQUESTED; RESOURCE_VERSION_CHANGED; DATASET_ACCESS_NOT_APPROVED; TOOL_ACCESS_NOT_APPROVED; POLICY_APPLICABILITY_UNKNOWN when applicability cannot be determined; HUMAN_APPROVAL_REQUIRED when current evaluation requires an Approval the request lacks; APPROVAL_EXPIRED; APPROVAL_POLICY_CHANGED; APPROVAL_INVALIDATED; REQUESTER_CANNOT_APPROVE; AUDIT_WRITE_FAILED.
4. WHEN the System performs a release recheck under Requirement 32.10 or 32.13, THE System SHALL apply only the conditions from AGENT_NOT_ACTIVE through TOOL_ACCESS_NOT_APPROVED in the order of criterion 3 to confirm a Hard Authorization Denial, together with one further condition checked first (an explicitly approved S4 amendment): the originating Integration of the Action Request is RETIRED, which is a Hard Authorization Denial with Reason Code INTEGRATION_RETIRED, and IF no denial is confirmed but applicability cannot be determined, THEN THE System SHALL withhold the output for that attempt only, return POLICY_APPLICABILITY_UNKNOWN, leave the Action Request status unchanged, and, when the audit store is writable, record the Finding and route it to the Use Case's Security Owner and to Administrators for review.
5. THE System SHALL rank every Hard Authorization Denial condition above every condition that evaluates the target request's own Approval, so that no Approval masks a Hard Authorization Denial; the supplied-Approval binding conditions APPROVAL_ALREADY_USED and APPROVAL_REQUEST_MISMATCH rank higher only because they reject the attempt without using any Approval.
6. THE System SHALL expose exactly one Primary Reason Code in each external response.
7. THE System SHALL record all matching Findings in the Audit Event under Requirement 15.12 and SHALL show them only to the users permitted by Requirement 11.13.

### Requirement 34: Idempotent Action Intake

**User Story:** As an AI platform engineer, I want every governed submission to carry a caller-generated idempotency key that the System enforces atomically, so that a retry after a lost response resolves to the original request instead of producing a second effect.

**Traceability:** AP-IDEM (closes the same-call reconciliation gap in Requirements 31.3 to 31.5 and 32.1), AR-B2, AP-U3, AP-U7, AP-U9, DES-D1 (glossary "Material Parameters"), DES-M1 (criteria 7 and 22), DES-M2 (criterion 12)

#### Acceptance Criteria

1. THE System SHALL require each Action Request submitted through the Gateway to carry a caller-generated Idempotency Key that is separate from its Correlation ID.
2. THE System SHALL derive the Idempotency Scope of each submission from the current Environment Generation, the authenticated Supported Integration credential, and the account of the Requester resolved under Requirement 9.11, and SHALL NOT derive any part of it from request body fields, from a Requester Session Reference, or from any other short-lived session token.
3. WHEN the System accepts the first submission for a scoped Idempotency Key, THE System SHALL durably record its Idempotency Mapping in the same transaction that records the Action Request and its initial Decision and, where Requirement 31.3 or 32.1 applies, commits its local effect or Dispatch Reservation, so that no committed local effect or Dispatch Reservation exists without its Idempotency Mapping.
4. THE System SHALL enforce the uniqueness of each scoped Idempotency Key atomically in the storage that records the Idempotency Mapping, so that when submissions with the same scoped key arrive concurrently, exactly one can create an Action Request and every other resolves under criterion 5 or 6, and SHALL NOT rely on a prior status lookup to enforce uniqueness.
5. IF a submission's scoped Idempotency Key is already mapped to an Action Request whose Request Digest differs from the digest of the submission's Material Parameters, THEN THE System SHALL reject the submission with IDEMPOTENCY_KEY_CONFLICT without evaluation or Execution, and SHALL record an Audit Event when the audit store is writable.
6. WHEN a submission's scoped Idempotency Key is already mapped to an Action Request with the same Request Digest, THE System SHALL resolve the submission to that original request without creating a new request, re-evaluating, or executing, and SHALL respond as criteria 7 to 12 specify.
7. WHEN the original request of criterion 6 is an EXECUTED Local Governed Write, THE System SHALL return ACTION_ALREADY_EXECUTED with the recorded status, the outcome reference, and the redacted Operation Receipt recorded at commit, subject to criterion 22, without another effect.
8. WHEN the original request of criterion 6 is an EXECUTED Local Governed Read, THE System SHALL return only its status and outcome reference and SHALL NOT release the data again.
9. WHILE the original request of criterion 6 is still being created, or its Execution Concurrency Boundary is held by an active attempt, THE System SHALL return ACTION_IN_PROGRESS as a Response-Only Result.
10. WHEN the original request of criterion 6 is INCOMPLETE, DENIED, FAILED, EXPIRED, or OUTPUT_WITHHELD, THE System SHALL return that terminal status and its recorded Primary Reason Code.
11. WHEN the original request of criterion 6 is AWAITING_APPROVAL, AUTHORIZED, or BLOCKED_PENDING_REVIEW, THE System SHALL return its current status and SHALL permit Execution only through the explicit-attempt rules of Requirements 12, 14, 31.6 to 31.12, and 32.2.
12. WHEN the original request of criterion 6 is a Hosted Model Operation that is DISPATCHED, RESULT_RECORDED, EXECUTED, or OUTCOME_UNKNOWN, THE System SHALL return only that status and its outcome reference, SHALL identify DISPATCHED and OUTCOME_UNKNOWN as uncertain outcomes, SHALL NOT redispatch, and SHALL release output only through an Output Release Request under Requirement 32.11.
13. IF the System cannot determine whether an Idempotency Mapping exists for a submission's scoped key, including because the mapping storage is unavailable or its state is uncertain, THEN THE System SHALL reject the submission as a Response-Only Result without creating a request, evaluating, or executing.
14. WHEN an authenticated Supported Integration requests status by Idempotency Key, THE System SHALL resolve the key only within the Idempotency Scope derived from that caller's current authentication, and SHALL return the request ID, status, Primary Reason Code, and outcome reference under Requirement 31.16.
15. IF a status lookup's Idempotency Key has no mapping in the caller's own Idempotency Scope, THEN THE System SHALL return the same not-found response whether or not the key exists in another scope.
16. THE System SHALL NOT treat possession of an Idempotency Key as authorization, and SHALL NOT let a status lookup by key return governed data or model output or bypass Requirements 11.12, 14.8, and 32.11.
17. IF the Requester cannot be established under Requirement 9.11, THEN THE System SHALL record the INCOMPLETE request under Requirement 10.11 without an Idempotency Mapping and SHALL NOT execute it.
18. THE System SHALL retain every Idempotency Mapping for the lifetime of the Environment Generation in which it was recorded.
19. IF an Action Request, Execution attempt, status lookup, or Requester Session Reference names or belongs to an Environment Generation other than the current one, THEN THE System SHALL reject it with ENVIRONMENT_GENERATION_MISMATCH without evaluation, Execution, or re-execution.
20. THE System SHALL treat Correlation IDs only as trace identifiers, SHALL NOT require them to be unique per action, and SHALL NOT use them for deduplication.
21. THE System SHALL configure SupportRefundAgent v1.0 to generate an Idempotency Key before its first submission of each intended operation, retain it until that operation's outcome is known, reuse it with identical Material Parameters for every retry of that operation, and use a new key for each new intended operation.
22. IF the caller is no longer authorized under the release recheck conditions of Requirement 33.4 for the operation when a retry under criterion 7 or Requirement 14.5 is evaluated, THEN THE System SHALL return only the status metadata it is currently permitted to receive, SHALL NOT return the Operation Receipt, and SHALL NOT repeat the local effect.
