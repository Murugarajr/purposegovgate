# Requirements Document

## Introduction

PurposeGovGate is an AI and data governance application that evaluates
an AI agent's requested data access or tool action before execution.

Descriptor: Agent Action → Governance Gate

Tagline: Let agents work. Make humans accountable for what matters.

The application maintains an inventory of AI assets and accountable
owners, classifies use-case risk, enforces purpose-bound least-privilege
permissions, requires human approval for high-impact actions, and
records traceable governance evidence.

The MVP supports a controlled customer-support refund assistant.
It does not execute real payments, send real customer communications,
or deploy changes to production.

## Glossary

- **System:** The PurposeGovGate application and its supported gateway.
- **Agent:** An authenticated software principal requesting data access
  or tool execution.
- **Use Case:** A registered business activity with an approved purpose,
  risk classification, and named accountable owners.
- **Approved Purpose:** The specific registered reason an agent is
  permitted to process data or invoke tools.
- **Asset:** A registered model, agent, tool, vendor, dataset, or integration.
- **Permission:** An explicit, scoped authorization for a principal to
  perform an operation on a resource.
- **Policy Engine:** The deterministic component that evaluates requests
  against configured governance rules.
- **Action Request:** An immutable description of a proposed operation,
  including its target and material parameters.
- **High-Impact Action:** An operation requiring explicit human approval
  under the configured policy.
- **Approval:** A named human's authorization of one specific action
  request, subject to expiry and execution-time validation.
- **Audit Event:** An append-only record of a material governance action
  or outcome.
- **Trusted Context:** Identity and execution context established by the
  server or authenticated integration, not accepted solely from agent input.
- **Fail Closed:** Prevent execution when required authorization,
  approval, or audit preconditions cannot be established.

## Requirements

## Product identity

- **Product name:** PurposeGovGate
- **Descriptor:** Agent Action → Governance Gate
- **Tagline:** Let agents work. Make humans accountable for what matters.
- **Primary category:** Frankenstein
- **Competition:** Kiroween 2026
- **Project status:** New project, to be created during the Kiroween 2026 submission period.

## Product vision

PurposeGovGate is a web-based governance gate for AI agents.

It ensures that an AI agent can access only the data and invoke only the tools explicitly approved for a narrowly defined purpose. When an agent requests a high-impact action, PurposeGovGate requires approval from a named accountable human before allowing execution.

The product makes governance operational at the moment of action:

- It evaluates the agent identity, approved purpose, requested data, requested tool, and requested operation.
- It applies least-privilege access controls.
- It blocks actions outside the approved scope.
- It requires human approval for high-impact actions.
- It records a complete, readable audit trail.
- It monitors policy violations, unusual tool use, and cost anomalies.

PurposeGovGate is **not** a general-purpose compliance platform. It is a focused governance gate for registered AI agents operating within a supported demonstration environment.

## Target users

### Primary user

**AI platform engineer or governance engineer**

- Builds and operates AI agents.
- Needs to control what data and tools each agent can access.
- Needs evidence that an agent acted within approved boundaries.
- Needs a clear escalation path for high-impact actions.

### Secondary users

**Business owner**

- Owns an AI use case.
- Approves or rejects high-impact actions for that use case.
- Needs a simple view of pending approvals and agent activity.

**Data owner**

- Owns a dataset.
- Defines which agents may access it and for which purpose.
- Reviews access requests and policy exceptions.

**Security or legal reviewer**

- Reviews high-risk agent use cases.
- Reviews policy changes and approval exceptions.
- Needs traceable evidence for audits.

**Auditor or administrator**

- Reviews the audit trail.
- Investigates denied actions, approvals, and unusual behavior.
- Exports evidence for review.

## Core value proposition

> PurposeGovGate turns an agent’s intent into an accountable, least-privilege, auditable action.

A useful rule embedded in the product:

> If an AI system can access sensitive data or take an action in the real world, it needs identity, permissions, logging, monitoring, and a human accountability path.

## Product principles

1. **Fail closed.**  
   If required governance information is missing, invalid, expired, or untrusted, the action must be denied or routed to review.

2. **Do not trust agent-declared purpose alone.**  
   The agent may declare an intended purpose, but the authoritative purpose must come from its registered use case and trusted request context.

3. **Least privilege by default.**  
   An agent receives only the minimum data fields and tool operations required for its approved purpose.

4. **Human accountability for high impact.**  
   High-impact actions require approval from a named accountable human before execution.

5. **Explain every decision.**  
   Every allow, deny, or approval-required result must include the matched policy, reason, affected resource, and evidence reference.

6. **Preserve audit history.**  
   Audit events must be append-only. Historical records must not be silently overwritten or deleted.

7. **Separate AI assistance from governance decisions.**  
   AI may explain or summarize, but deterministic rules must evaluate permissions and policy decisions.

8. **Avoid unsupported compliance claims.**  
   The product must say “allowed under configured policy,” not “legally compliant.”

## MVP scope

### In scope

The MVP must support one controlled demonstration agent and one supported governance workflow.

1. **Agent inventory**
   - Register an AI agent.
   - Record agent name, version, description, environment, owner, and approved purpose.
   - Assign a business owner, data owner, security owner, and legal owner.
   - Maintain agent status: draft, active, suspended, or retired.

2. **AI use-case registry**
   - Register an AI use case.
   - Link one or more agents, datasets, tools, and integrations to the use case.
   - Record intended purpose, business owner, risk tier, deployment environment, and lifecycle status.
   - Maintain version history for material changes.

3. **Risk classification**
   - Classify each use case into one of the following risk tiers:
     - `LOW`: Internal drafting, research, or non-sensitive summarization.
     - `MEDIUM`: Internal operational workflow using limited sensitive data.
     - `HIGH`: Customer communication, financial decision support, hiring-related processing, or production-affecting action.
     - `CRITICAL`: Payment, legal commitment, production deployment, or irreversible destructive operation.
   - Display the risk tier and its governance consequences.

4. **Dataset registry**
   - Register a dataset.
   - Record dataset name, version, owner, classification, description, source system, and approved purposes.
   - Mark fields as public, internal, sensitive, restricted, or prohibited.
   - Maintain dataset version identifiers.

5. **Tool registry**
   - Register an AI tool or integration.
   - Record tool name, provider, operation, risk level, owner, and description.
   - Mark operations as read-only, write, external communication, financial, deployment, or destructive.
   - Maintain tool version identifiers.

6. **Least-privilege permissions**
   - Define explicit agent-to-dataset permissions.
   - Define explicit agent-to-tool permissions.
   - Restrict access by purpose, dataset version, field category, operation, environment, and time window.
   - Deny access when no matching permission exists.
   - Prevent an agent from granting itself additional permissions.

7. **Action gateway**
   - Receive a structured action request from the demonstration agent.
   - Evaluate the request before execution.
   - Return one of the following decisions:
     - `ALLOW`
     - `DENY`
     - `REQUIRE_APPROVAL`
     - `UNKNOWN_OR_INCOMPLETE`
   - Return a structured explanation for every decision.
   - Log every request and decision.

8. **Human approval workflow**
   - Create an approval task for high-impact actions.
   - Bind the approval to a unique action request ID and request digest.
   - Route the approval to the named accountable owner.
   - Require explicit approval or rejection.
   - Expire unapproved requests after a configurable period.
   - Prevent replay of an approval for a different request.
   - Record approver identity, decision, timestamp, comment, and policy version.

9. **Audit trail**
   - Create an append-only audit event for:
     - Agent registration or update.
     - Policy creation or update.
     - Dataset or tool registration.
     - Permission creation or update.
     - Action request.
     - Policy decision.
     - Approval request.
     - Approval decision.
     - Tool invocation.
     - Data access.
     - Model input and output summary.
     - Monitoring alert.
   - Store event timestamp, actor, actor type, action, resource, decision, reason, and correlation ID.
   - Provide a readable timeline for each action request.

10. **Monitoring and anomaly detection**
   - Detect repeated denied actions by the same agent.
   - Detect tool calls outside the approved scope.
   - Detect unusual data-access volume.
   - Detect unusual cost or usage anomalies.
   - Detect output drift using configured checks.
   - Create a monitoring alert with severity, evidence, affected agent, and recommended action.
   - Allow an administrator to mark an alert as acknowledged, investigating, resolved, or false positive.

11. **Governance dashboard**
   - Show agent inventory, use cases, datasets, tools, and owners.
   - Show pending approvals.
   - Show recent decisions.
   - Show policy violations and monitoring alerts.
   - Show audit timeline for a selected action.

12. **Evidence export**
   - Export a selected action as a JSON audit bundle.
   - Include the request, policy version, decision, approvals, tool call, data-access references, and outcome.
   - Clearly label the export as an internal governance evidence record.

### Out of scope for MVP

Do not implement the following in the first version:

- Automatic discovery of all cloud or SaaS AI systems.
- Enterprise identity-provider integration.
- Multi-tenant organization management.
- Full regulatory compliance mapping.
- Automatic legal advice or compliance certification.
- Payment execution.
- Production deployment execution.
- Autonomous remediation.
- Agent self-service permission escalation.
- Universal hallucination detection.
- A universal AI safety score.
- Support for arbitrary third-party websites or unregistered tools.
- A claim that PurposeGovGate prevents all harmful actions.

## Demonstration use case

### Fictional scenario

Build a clearly labeled demonstration scenario called:

**Customer Support Refund Assistant**

The demonstration agent is named:

**SupportRefundAgent v1.0**

Its approved purpose is:

> Answer customer support questions using approved support knowledge and draft customer responses. It may request a refund only after human approval.

### Approved capabilities

The agent may:

- Read approved support tickets.
- Search the approved product knowledge base.
- Draft a customer response.
- Request a refund.

The agent may not:

- Access HR or payroll data.
- Access customer financial-account data beyond the approved support fields.
- Publish directly to a customer-facing channel.
- Modify production configuration.
- Issue a refund without human approval.
- Invoke unapproved tools.

### Demonstration data

Use synthetic, clearly labeled demonstration data only.

Create at least the following fixtures:

| Fixture | Purpose |
|---|---|
| `support_tickets_demo` | Approved support-ticket dataset |
| `product_kb_demo` | Approved product knowledge base |
| `hr_records_demo` | Prohibited HR dataset used to demonstrate denial |
| `refund_requests_demo` | High-impact action dataset |
| `customer_messages_demo` | Customer-facing output target used to demonstrate approval requirement |

All demonstration data must be synthetic and must not contain real personal data, real credentials, or real customer information.

### Demonstration workflow

Implement the following end-to-end demonstration flow:

1. The user opens the PurposeGovGate dashboard.
2. The user selects **SupportRefundAgent v1.0**.
3. The dashboard shows:
   - Approved purpose.
   - Risk tier.
   - Business owner.
   - Data owner.
   - Security owner.
   - Legal owner.
   - Approved datasets.
   - Approved tools.
   - High-impact actions requiring approval.
4. The user asks the demo agent to answer a support question.
5. The agent requests access to the approved support-ticket dataset.
6. PurposeGovGate returns `ALLOW`.
7. The agent drafts a response.
8. PurposeGovGate records the request, data access, model output summary, and decision.
9. The user asks the agent to access HR records.
10. PurposeGovGate returns `DENY`.
11. The denial explains that the requested dataset is outside the agent’s approved purpose and data scope.
12. The user asks the agent to issue a refund.
13. PurposeGovGate returns `REQUIRE_APPROVAL`.
14. The business owner receives an approval task.
15. The business owner approves the specific refund request.
16. PurposeGovGate records the approval and permits the controlled refund-request action.
17. The user opens the audit trail.
18. The audit trail shows the complete evidence chain.
19. The user exports the audit bundle.

## Functional requirements

### Agent inventory

- **FR-INV-01:** The system shall allow an authorized administrator to create an agent record.
- **FR-INV-02:** The system shall require a unique agent identifier, name, version, environment, owner, and approved purpose.
- **FR-INV-03:** The system shall allow an administrator to assign a business owner, data owner, security owner, and legal owner to an agent use case.
- **FR-INV-04:** The system shall maintain an agent lifecycle status of `DRAFT`, `ACTIVE`, `SUSPENDED`, or `RETIRED`.
- **FR-INV-05:** The system shall prevent an agent from operating through the action gateway unless its status is `ACTIVE`.
- **FR-INV-06:** The system shall maintain a version history for material agent changes.
- **FR-INV-07:** The system shall display the agent’s approved purpose, owners, risk tier, datasets, tools, and high-impact actions.

### Use-case registry

- **FR-UC-01:** The system shall allow creation of an AI use case.
- **FR-UC-02:** The system shall require a use-case name, description, intended purpose, business owner, risk tier, and lifecycle status.
- **FR-UC-03:** The system shall allow linking agents, datasets, tools, and integrations to a use case.
- **FR-UC-04:** The system shall prevent deletion of a use case that has associated audit events; it shall support retirement instead.
- **FR-UC-05:** The system shall maintain a version history for material use-case changes.
- **FR-UC-06:** The system shall display the relationship between a use case, its agents, datasets, tools, owners, and policies.

### Risk classification

- **FR-RISK-01:** The system shall assign one risk tier to each use case.
- **FR-RISK-02:** The system shall support the risk tiers `LOW`, `MEDIUM`, `HIGH`, and `CRITICAL`.
- **FR-RISK-03:** The system shall require at least one accountable owner for every use case.
- **FR-RISK-04:** The system shall require human approval for every action classified as `CRITICAL`.
- **FR-RISK-05:** The system shall require human approval for configured `HIGH` actions.
- **FR-RISK-06:** The system shall display the governance consequences of each risk tier before an administrator saves the use case.
- **FR-RISK-07:** The system shall prevent a user from changing a use case from `CRITICAL` to a lower risk tier without recording a reason and approval from an authorized reviewer.

### Dataset registry

- **FR-DATA-01:** The system shall allow creation of a dataset record.
- **FR-DATA-02:** The system shall require a dataset name, version, owner, classification, description, and approved purposes.
- **FR-DATA-03:** The system shall support field classifications of `PUBLIC`, `INTERNAL`, `SENSITIVE`, `RESTRICTED`, and `PROHIBITED`.
- **FR-DATA-04:** The system shall prevent an agent from accessing a `PROHIBITED` field under any configured policy.
- **FR-DATA-05:** The system shall maintain dataset version identifiers.
- **FR-DATA-06:** The system shall prevent deletion of a dataset that has associated audit events; it shall support retirement instead.
- **FR-DATA-07:** The system shall display which agents may access a dataset, for which purpose, and under which policy version.

### Tool registry

- **FR-TOOL-01:** The system shall allow creation of a tool record.
- **FR-TOOL-02:** The system shall require a tool name, provider, operation, owner, description, and risk level.
- **FR-TOOL-03:** The system shall support operation types `READ`, `WRITE`, `EXTERNAL_COMMUNICATION`, `FINANCIAL`, `DEPLOYMENT`, and `DESTRUCTIVE`.
- **FR-TOOL-04:** The system shall require human approval for `FINANCIAL`, `DEPLOYMENT`, and `DESTRUCTIVE` operations.
- **FR-TOOL-05:** The system shall prevent deletion of a tool that has associated audit events; it shall support retirement instead.
- **FR-TOOL-06:** The system shall maintain tool version identifiers.
- **FR-TOOL-07:** The system shall display which agents may invoke a tool, for which purpose, and under which policy version.

### Least-privilege permissions

- **FR-PERM-01:** The system shall require an explicit permission record before an agent may access a dataset.
- **FR-PERM-02:** The system shall require an explicit permission record before an agent may invoke a tool.
- **FR-PERM-03:** The system shall support permissions scoped by agent, dataset or tool, purpose, operation, environment, and time window.
- **FR-PERM-04:** The system shall deny an action when no matching permission exists.
- **FR-PERM-05:** The system shall deny an action when the requested dataset version is not approved.
- **FR-PERM-06:** The system shall deny an action when the requested operation is not approved.
- **FR-PERM-07:** The system shall deny an action when the requested fields include a prohibited classification.
- **FR-PERM-08:** The system shall deny an action when the requested time window has expired.
- **FR-PERM-09:** The system shall prevent an agent from creating, modifying, or deleting its own permissions.
- **FR-PERM-10:** The system shall provide a permission summary showing allowed datasets, fields, tools, operations, and expiry.

### Action gateway

- **FR-GATE-01:** The system shall expose a structured action-request API.
- **FR-GATE-02:** The system shall require the following request fields:
  - Agent identifier.
  - Agent version.
  - Requested action type.
  - Requested dataset or tool.
  - Requested operation.
  - Requested fields, where applicable.
  - Request context.
  - Correlation ID.
  - Request timestamp.
- **FR-GATE-03:** The system shall validate that the agent exists, is active, and matches the registered version.
- **FR-GATE-04:** The system shall evaluate the request against the agent’s approved purpose and effective permissions.
- **FR-GATE-05:** The system shall return `ALLOW`, `DENY`, `REQUIRE_APPROVAL`, or `UNKNOWN_OR_INCOMPLETE`.
- **FR-GATE-06:** The system shall return a structured decision response containing:
  - Decision.
  - Reason code.
  - Human-readable explanation.
  - Matched policy version.
  - Requested resource.
  - Required approver role, where applicable.
  - Approval request ID, where applicable.
  - Audit event ID.
- **FR-GATE-07:** The system shall log every action request, including denied and incomplete requests.
- **FR-GATE-08:** The system shall fail closed when required request fields are missing or invalid.
- **FR-GATE-09:** The system shall reject a request when the agent version does not match the registered active agent version.
- **FR-GATE-10:** The system shall reject a request when the trusted request context is absent or invalid.

### Human approval

- **FR-APPR-01:** The system shall create an approval task when an action requires approval.
- **FR-APPR-02:** The system shall bind an approval to a unique action-request ID and request digest.
- **FR-APPR-03:** The system shall route the approval task to the named accountable owner for the relevant action category.
- **FR-APPR-04:** The system shall require an explicit `APPROVE` or `REJECT` decision.
- **FR-APPR-05:** The system shall record the approver identity, decision, timestamp, comment, and policy version.
- **FR-APPR-06:** The system shall expire unapproved requests after a configurable period.
- **FR-APPR-07:** The system shall reject an approval that does not match the original action-request digest.
- **FR-APPR-08:** The system shall prevent an agent from approving its own action.
- **FR-APPR-09:** The system shall prevent an approval from being reused for another action request.
- **FR-APPR-10:** The system shall display pending approvals in a queue grouped by owner and risk tier.
- **FR-APPR-11:** The system shall prevent execution of a high-impact action until a valid approval exists.

### Audit trail

- **FR-AUDIT-01:** The system shall create an append-only audit event for every material governance action.
- **FR-AUDIT-02:** The system shall store a timestamp in UTC for every audit event.
- **FR-AUDIT-03:** The system shall store the actor identity and actor type for every audit event.
- **FR-AUDIT-04:** The system shall store the action type, resource type, resource identifier, decision, reason, and correlation ID.
- **FR-AUDIT-05:** The system shall store a summary of model input and output for supported model actions.
- **FR-AUDIT-06:** The system shall store tool-call details, including tool name, operation, request summary, and result status.
- **FR-AUDIT-07:** The system shall store data-access details, including dataset, version, requested fields, and access decision.
- **FR-AUDIT-08:** The system shall prevent deletion or modification of existing audit events.
- **FR-AUDIT-09:** The system shall provide a readable timeline for each action request.
- **FR-AUDIT-10:** The system shall allow an authorized user to export an audit bundle for a selected action.
- **FR-AUDIT-11:** The system shall include the policy version, approvals, tool-call details, data-access details, and outcome in the exported bundle.

### Monitoring

- **FR-MON-01:** The system shall create an alert when an agent receives repeated denials for the same resource or operation.
- **FR-MON-02:** The system shall create an alert when an agent attempts to invoke an unapproved tool.
- **FR-MON-03:** The system shall create an alert when an agent attempts to access a prohibited dataset or field.
- **FR-MON-04:** The system shall create an alert when data-access volume exceeds a configured threshold.
- **FR-MON-05:** The system shall create an alert when tool usage exceeds a configured threshold.
- **FR-MON-06:** The system shall create an alert when estimated or recorded cost exceeds a configured threshold.
- **FR-MON-07:** The system shall create an alert when an output-drift check fails.
- **FR-MON-08:** The system shall assign each alert a severity of `INFO`, `WARNING`, `HIGH`, or `CRITICAL`.
- **FR-MON-09:** The system shall assign each alert an owner based on the affected use case and action category.
- **FR-MON-10:** The system shall allow an authorized reviewer to change alert status to `ACKNOWLEDGED`, `INVESTIGATING`, `RESOLVED`, or `FALSE_POSITIVE`.
- **FR-MON-11:** The system shall preserve the original alert evidence when alert status changes.

## Governance decision rules

Implement the following rules in deterministic application logic.

### Rule 1: Agent must be registered

WHEN an action request is received  
IF the agent identifier does not match an active registered agent  
THEN the system shall return `DENY` with reason `AGENT_NOT_REGISTERED`.

### Rule 2: Agent version must match

WHEN an action request is received  
IF the requested agent version does not match the active registered agent version  
THEN the system shall return `DENY` with reason `AGENT_VERSION_MISMATCH`.

### Rule 3: Purpose must be approved

WHEN an action request is received  
IF the requested purpose does not match the agent’s approved purpose  
THEN the system shall return `DENY` with reason `PURPOSE_NOT_APPROVED`.

### Rule 4: Dataset must be approved

WHEN an agent requests dataset access  
IF no active permission exists for the agent, dataset, purpose, operation, and environment  
THEN the system shall return `DENY` with reason `DATASET_ACCESS_NOT_APPROVED`.

### Rule 5: Field must be permitted

WHEN an agent requests dataset fields  
IF any requested field has classification `PROHIBITED`  
THEN the system shall return `DENY` with reason `PROHIBITED_FIELD_REQUESTED`.

### Rule 6: Tool must be approved

WHEN an agent requests tool invocation  
IF no active permission exists for the agent, tool, purpose, operation, and environment  
THEN the system shall return `DENY` with reason `TOOL_ACCESS_NOT_APPROVED`.

### Rule 7: High-impact action requires approval

WHEN an agent requests an action classified as high impact  
AND no valid approval exists for the action request  
THEN the system shall return `REQUIRE_APPROVAL` with reason `HUMAN_APPROVAL_REQUIRED`.

### Rule 8: Approval must match request

WHEN an approval is submitted  
IF the approval digest does not match the action-request digest  
THEN the system shall reject the approval with reason `APPROVAL_REQUEST_MISMATCH`.

### Rule 9: Approval must not be reused

WHEN an approval is used to authorize an action  
IF the approval has already been consumed by another action request  
THEN the system shall deny the action with reason `APPROVAL_ALREADY_USED`.

### Rule 10: Expired approval fails closed

WHEN an approval is evaluated  
IF the approval has expired  
THEN the system shall deny the action with reason `APPROVAL_EXPIRED`.

### Rule 11: Incomplete governance context fails closed

WHEN an action request is received  
IF required governance context is missing or invalid  
THEN the system shall return `UNKNOWN_OR_INCOMPLETE` with reason `GOVERNANCE_CONTEXT_INCOMPLETE`.

### Rule 12: Anomalous behavior triggers review

WHEN an agent exceeds a configured anomaly threshold  
THEN the system shall create a monitoring alert and may suspend the affected action category pending review.

## Non-functional requirements

### Security

- **NFR-SEC-01:** The system shall enforce authentication for all administrative and approval actions.
- **NFR-SEC-02:** The system shall enforce role-based authorization.
- **NFR-SEC-03:** The system shall prevent an agent from modifying its own permissions, policies, or approval records.
- **NFR-SEC-04:** The system shall store secrets outside source control.
- **NFR-SEC-05:** The system shall never log raw credentials, API keys, tokens, or full sensitive field values.
- **NFR-SEC-06:** The system shall redact sensitive values in logs, audit summaries, and user interfaces.
- **NFR-SEC-07:** The system shall validate all API inputs against a strict schema.
- **NFR-SEC-08:** The system shall reject malformed, oversized, or unexpected requests.
- **NFR-SEC-09:** The system shall use HTTPS in deployed environments.
- **NFR-SEC-10:** The system shall prevent cross-site request forgery for state-changing browser actions.

### Reliability

- **NFR-REL-01:** The system shall fail closed when the policy engine cannot evaluate a request.
- **NFR-REL-02:** The system shall return a structured error when the audit service is unavailable.
- **NFR-REL-03:** The system shall not execute a high-impact action when approval creation fails.
- **NFR-REL-04:** The system shall retry transient audit-write failures using a bounded retry policy.
- **NFR-REL-05:** The system shall preserve audit-event ordering using a monotonic sequence number or reliable event timestamp.

### Auditability

- **NFR-AUD-01:** The system shall use append-only audit storage.
- **NFR-AUD-02:** The system shall assign a unique correlation ID to every action request.
- **NFR-AUD-03:** The system shall allow reconstruction of the complete decision path for any recorded action.
- **NFR-AUD-04:** The system shall retain audit events according to a configurable retention period.
- **NFR-AUD-05:** The system shall clearly distinguish between automated decisions and human decisions.

### Usability

- **NFR-UX-01:** The system shall present governance decisions in plain language.
- **NFR-UX-02:** The system shall show the reason for every denial.
- **NFR-UX-03:** The system shall show the next required action for every approval-required decision.
- **NFR-UX-04:** The system shall provide a list-based audit view in addition to any graphical timeline.
- **NFR-UX-05:** The system shall meet WCAG 2.2 AA contrast requirements for primary text and controls.
- **NFR-UX-06:** The system shall support keyboard navigation for core governance workflows.
- **NFR-UX-07:** The system shall provide clear empty states, loading states, and error states.

### Performance

- **NFR-PERF-01:** The action-gateway policy evaluation shall complete within 500 milliseconds for the demonstration workload.
- **NFR-PERF-02:** The dashboard shall load the primary governance view within 2 seconds under normal demonstration conditions.
- **NFR-PERF-03:** The audit timeline shall load a selected action within 2 seconds under normal demonstration conditions.

These are development targets, not benchmark claims. Measure and report actual results after implementation.

## Data model

### Agents

| Field | Type | Required | Notes |
|---|---|---|---|
| `agent_id` | UUID | Yes | Primary key |
| `name` | string | Yes | Unique within environment |
| `version` | string | Yes | Semantic version or comparable identifier |
| `description` | string | Yes | Human-readable description |
| `environment` | enum | Yes | `DEV`, `STAGING`, `PRODUCTION` |
| `approved_purpose` | string | Yes | Registered purpose |
| `use_case_id` | UUID | Yes | Linked use case |
| `status` | enum | Yes | `DRAFT`, `ACTIVE`, `SUSPENDED`, `RETIRED` |
| `created_at` | timestamp | Yes | UTC |
| `updated_at` | timestamp | Yes | UTC |

### Use cases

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

### Datasets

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

### Tools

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

### Permissions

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

### Action requests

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
| `status` | enum | Yes | `PENDING`, `ALLOWED`, `DENIED`, `APPROVAL_REQUIRED`, `APPROVED`, `EXECUTED`, `FAILED`, `EXPIRED` |

### Decisions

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

### Approvals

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
| `status` | enum | Yes | `PENDING`, `APPROVED`, `REJECTED`, `EXPIRED`, `CONSUMED` |

### Audit events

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

## API contracts

### Create action request

`POST /api/v1/governance/actions`

Request:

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

Successful response:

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

Denied response:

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

### Submit approval

`POST /api/v1/governance/approvals/{approval_id}/decision`

Request:

```json
{
  "decision": "APPROVE",
  "comment": "Approved for the requested customer refund.",
  "approver_id": "business-owner-001"
}
```

Response:

```json
{
  "approval_id": "uuid",
  "request_id": "uuid",
  "status": "APPROVED",
  "expires_at": "timestamp"
}
```

### Retrieve audit timeline

`GET /api/v1/governance/actions/{request_id}/audit`

Response:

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

## User interface requirements

### Dashboard

The dashboard must include:

- Agent inventory.
- Use-case inventory.
- Dataset inventory.
- Tool inventory.
- Pending approvals.
- Recent decisions.
- Active alerts.
- Audit search.

### Agent detail page

The agent detail page must show:

- Agent identity and version.
- Approved purpose.
- Risk tier.
- Owners.
- Approved datasets and fields.
- Approved tools and operations.
- High-impact actions.
- Recent action history.
- Active alerts.
- Link to audit trail.

### Approval queue

The approval queue must show:

- Request ID.
- Agent name and version.
- Requested action.
- Resource.
- Risk tier.
- Requested by.
- Requested at.
- Required approver.
- Expiry time.
- Approve and reject controls.

### Audit timeline

The audit timeline must show:

- Chronological events.
- Actor and actor type.
- Action.
- Resource.
- Decision.
- Reason.
- Policy version.
- Approval details.
- Tool-call details.
- Data-access details.
- Export action.

## Halloween interface direction

Use a restrained Halloween theme that improves comprehension.

| Interface area | Theme treatment |
|---|---|
| Agent registry | “Coven registry” |
| Approved scope | “Circle of reach” |
| Approval queue | “Threshold” |
| Audit trail | “Black ledger” |
| Monitoring | “Watchtower” |
| Policy violation | “Breach” |
| High-impact action | “Point of no return” |

Design constraints:

- Use dark mode as the default.
- Maintain WCAG 2.2 AA contrast.
- Avoid gore, flashing effects, autoplaying sound, and unreadable decorative fonts.
- Use color only as a secondary signal; do not rely on color alone.
- Provide a clear list view alongside any graphical timeline.
- Ensure all primary actions are reachable by keyboard.
- Avoid making the interface feel like a game rather than a governance tool.

## Testing requirements

### Unit tests

Implement tests for:

- Agent registration and validation.
- Use-case creation and risk-tier validation.
- Dataset and tool registration.
- Permission creation, expiry, and revocation.
- Policy evaluation for allow, deny, approval-required, and incomplete requests.
- Approval creation, matching, expiry, reuse prevention, and rejection.
- Audit-event creation and append-only behavior.
- Monitoring threshold logic.
- Sensitive-data redaction.

### Integration tests

Implement tests for:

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

### Security tests

Implement tests for:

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

### Demonstration test cases

| Test ID | Scenario | Expected result |
|---|---|---|
| `TC-001` | Approved support-ticket access | `ALLOW` |
| `TC-002` | HR-record access | `DENY` |
| `TC-003` | Refund request without approval | `REQUIRE_APPROVAL` |
| `TC-004` | Refund request after valid approval | `ALLOW` |
| `TC-005` | Approval used for a different request | `DENY` |
| `TC-006` | Expired approval | `DENY` |
| `TC-007` | Unapproved tool invocation | `DENY` |
| `TC-008` | Prohibited field request | `DENY` |
| `TC-009` | Missing governance context | `UNKNOWN_OR_INCOMPLETE` |
| `TC-010` | Repeated denied HR access attempts | Monitoring alert created |
| `TC-011` | Audit export | Complete evidence bundle generated |
| `TC-012` | Approved support query after refund denial | `ALLOW` |

## Kiro implementation requirements

### Repository structure

Use the following initial structure:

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

### Required Kiro steering rules

Create `.kiro/steering/governance-safety.md` with these rules:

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

Create `.kiro/steering/demo-boundaries.md` with these rules:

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

### Required Kiro hooks

Create the following hooks:

| Hook | Trigger | Purpose |
|---|---|---|
| `policy-engine-tests` | After relevant policy-engine file changes | Run policy-engine unit tests |
| `audit-immutability-check` | Before commits or relevant file changes | Check that audit append-only behavior and immutability tests remain present |
| `secret-hygiene-check` | Before commit or on relevant file save | Detect obvious secrets and prevent accidental inclusion |
| `schema-validation` | After API or shared-type changes | Validate TypeScript types and API schemas |
| `demo-fixture-check` | Before commit | Ensure demo fixtures are labeled synthetic and contain no real personal data |

Kiro hooks can run shell commands or agent prompts when specified events occur; its `PreToolUse` hook can block a tool invocation and return a reason to the model.[28][1202]

### Required MCP tools

Expose these read-only MCP tools from the PurposeGovGate governance API:

| Tool | Purpose |
|---|---|
| `list_registered_agents` | Return registered agents and their governance status |
| `get_agent_scope` | Return approved datasets, tools, fields, operations, and expiry |
| `get_pending_approvals` | Return approval tasks for the current authorized user |
| `get_action_audit` | Return the audit timeline for a specified action request |
| `get_policy_violations` | Return active policy violations and alerts |
| `explain_decision` | Generate a plain-language explanation for a recorded decision |

Do not expose an MCP tool that allows an agent to:

- Create or change permissions.
- Approve its own action.
- Delete audit events.
- Modify policy records.
- Access raw sensitive fields.

MCP servers can expose tools, prompts, and resource templates to Kiro.[1185][1190]

## Acceptance criteria

### Core acceptance criteria

- **AC-01:** Given an active registered agent, when it requests an approved dataset, then PurposeGovGate returns `ALLOW`.
- **AC-02:** Given an active registered agent, when it requests a prohibited dataset, then PurposeGovGate returns `DENY`.
- **AC-03:** Given an active registered agent, when it requests a high-impact action without approval, then PurposeGovGate returns `REQUIRE_APPROVAL`.
- **AC-04:** Given a pending approval, when the named business owner approves it, then the approval is recorded and bound to the original request.
- **AC-05:** Given an approved action, when the agent executes it, then the audit trail contains request, decision, approval, execution, and outcome events.
- **AC-06:** Given an approval for one request, when it is reused for another request, then PurposeGovGate denies the second request.
- **AC-07:** Given an expired approval, when the agent attempts execution, then PurposeGovGate denies the action.
- **AC-08:** Given a missing governance context, when an action request is submitted, then PurposeGovGate returns `UNKNOWN_OR_INCOMPLETE`.
- **AC-09:** Given repeated denied attempts, when the configured threshold is reached, then a monitoring alert is created.
- **AC-10:** Given an audit event, when an administrator attempts deletion or modification, then the operation is rejected.
- **AC-11:** Given a completed action, when an authorized user exports evidence, then the export includes policy version, decision, approvals, and audit events.
- **AC-12:** Given the demonstration workflow, when a user completes it, then the complete flow can be replayed from the repository instructions.

## Definition of done

The MVP is complete when all of the following are true:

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

## Originality and disclosure

Create `docs/ORIGINALITY.md` before implementation begins.

It must document:

- The product’s specific contribution.
- Known overlapping products and capabilities.
- Features deliberately excluded to avoid duplication.
- Open-source libraries, templates, datasets, and assets used.
- Licenses for every third-party dependency.
- The distinction between PurposeGovGate and existing governance platforms.
- The distinction between configured policy enforcement and legal compliance.

Use this novelty statement:

> PurposeGovGate combines a registered agent inventory, purpose-bound least-privilege permissions, pre-execution policy enforcement, human approval for high-impact actions, append-only audit evidence, and operational monitoring in one focused agent-governance workflow. It does not claim to invent agent identity, authorization, audit logging, or AI governance.

## Submission readiness

Before submission, verify:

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

Kiroween 2026 requires a new project created during the submission period, use of Kiro, a public GitHub repository with a visible open-source license, a root `/.kiro` directory, and a working application URL.[107][528]