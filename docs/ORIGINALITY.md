# Originality and disclosure

This document states what PurposeGovGate contributes, what it overlaps with, what it leaves out on purpose, and what it is built from. It is written for reviewers of the Kiroween 2026 submission. It does not compare features of named commercial products.

## Novelty statement

> PurposeGovGate combines a registered agent inventory, purpose-bound least-privilege permissions, pre-execution policy enforcement, human approval for high-impact actions, append-only audit evidence, and operational monitoring in one focused agent-governance workflow. It does not claim to invent agent identity, authorization, audit logging, or AI governance.

## The specific contribution

The project is a small, working demonstration of one idea: an AI agent's action is checked against a registered purpose and a least-privilege Permission before it runs, a person approves the high-impact ones, and the evidence of what was decided and done is kept in an append-only record. In particular:

- **A gate in front of one supported integration.** Actions reach the System only through a Gateway, which authenticates the integration, binds each request to a person's session reference, and evaluates a deterministic policy. The same input gives the same Decision and the same reason code.
- **Approval bound to the exact request.** An approval is tied to a keyed digest of the request's Material Parameters, is single-use, expires, and is revalidated at the moment of execution. Changed parameters need a new approval.
- **One commit point.** The local effect, its audit evidence and the consumption of the approval commit together or not at all.
- **Hosted model calls with a stated limit.** The System makes at most one application-initiated call per request, never retries it automatically, and checks authorization again before any output is released.
- **Honest monitoring.** Eight named checks, each shown with its inputs, threshold and limitation, and each shown as "not evaluated" when it could not run.
- **Read-only MCP access** and an **operator-only environment reset** that cannot be reached from the web, the Gateway or any tool.

## Known overlapping products and capabilities

Each of these exists elsewhere, and PurposeGovGate does not claim to have invented any of them:

- Policy engines and policy-as-code tools (for example Open Policy Agent) that evaluate allow and deny rules.
- API gateways and service meshes that authenticate callers and enforce per-route rules.
- Identity and access management and authorization services, including approval and just-in-time access workflows.
- Audit-log, SIEM and observability products that store and search event records.
- LLM tracing and AI-governance or AI-risk platforms that keep inventories of models and use cases.
- MCP servers and gateways that expose tools to agent clients.

## Features deliberately left out

To avoid duplicating those products, and to keep the MVP honest, the following are excluded: automatic discovery of agents or integrations; single sign-on and identity federation; real payment or messaging providers (the refund and outbox flows act only on synthetic fixtures); audit-retention enforcement (the setting is informational); production deployment execution by an agent; multi-instance operation; and any claim of legal or regulatory compliance.

## Open-source software used

The full list of every package, runtime and development, with its license, is in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The direct dependencies are:

| Package | License | Used for |
|---|---|---|
| fastify, @fastify/cookie, @fastify/static | MIT | HTTP server, cookies, static files |
| pg, kysely | MIT | PostgreSQL access and typed queries |
| pino | MIT | structured, redacting logs |
| argon2 | MIT | password hashing |
| canonicalize | Apache-2.0 | canonical JSON for request digests |
| zod | MIT | schema validation |
| react, react-dom | MIT | web interface |
| @modelcontextprotocol/sdk | MIT | the read-only MCP server |
| vite, @vitejs/plugin-react | MIT | web build (development) |
| typescript | Apache-2.0 | language and type checking (development) |
| tsx | MIT | runs the TypeScript server and command line |
| vitest, fast-check | MIT | unit, integration and property tests (development) |
| @playwright/test | Apache-2.0 | browser tests (development) |
| @axe-core/playwright and axe-core | MPL-2.0 | automated accessibility checks (development only) |
| eslint, typescript-eslint, @eslint/js, prettier | MIT | linting and formatting (development) |

The project's own license has not been chosen. No third-party datasets or fonts are used (the web interface uses the system font stack). All demonstration data is synthetic and is described in [DEMO_DATA.md](DEMO_DATA.md).

**Hero images.** The web interface contains two decorative images, bundled with the build and served from the application's own origin:

| File | Used for |
|---|---|
| `apps/web/src/assets/hero-seal.svg` (1200×900 SVG) | the framed illustration in the hero: requests streaming into the logo's keyhole seal, a four-colour decision ring, and paths that continue, wait for a person or stop |
| `apps/web/src/assets/hero-circuit.svg` (1440×800 SVG) | the subdued circuit background behind the hero |

Both are AI-generated: an AI coding assistant proposed three illustration options and the project owner chose one. The assistant wrote them as plain SVG shapes in code. No external image, image-generation service or third-party artwork was used, and the seal reuses the project's own logo drawing. No license, copyright or legal clearance is claimed for them. The interface discloses this in a visible caption under the hero illustration: "Hero illustration and circuit background are AI-generated." They are decorative and carry no information that the page text does not.

These drawings replace two AI-generated raster images that the project owner had supplied from a separate Base44 prototype. Those images are no longer in the current tree. The original JPEGs are retained only in a separate local development history and are not included in this publication branch's reachable history. The terms for using or redistributing them were never confirmed.

**Logo.** The logo is an AI-generated concept: an AI coding assistant proposed three options and the project owner chose one. The mark is a ring of sixteen ticks for the append-only audit trail around a keyhole for purpose-bound permission. With the coding assistant's help, it was implemented as plain SVG shapes written as code. No license, copyright or legal clearance is claimed for it. It uses no fonts of its own. The same drawing appears in `apps/web/src/LogoMark.tsx`, the favicon `apps/web/public/favicon.svg` and the files in `docs/brand/`, whose lockups set the name and the tagline ("Agent action → governance gate") in the system font stack.

## Distinction from existing governance platforms

PurposeGovGate is not a governance platform. It governs one Supported Integration and one demonstration workflow. It keeps a Recorded Inventory (what was registered, not what was discovered), applies the checks it was configured with, and monitors only the eight Monitoring Checks it defines. It has no connectors, no catalog of external systems, no workflow engine beyond one approval step, and no reporting beyond the evidence it exports.

## Configured policy enforcement is not legal compliance

An ALLOW means "allowed under configured policy". It is not a statement that an action is lawful, certified or compliant with any regulation, and no screen, export or document in this project says so. Risk tiers are an internal governance classification. Audit storage is append-only under normal application controls and is not tamper-proof. The environment reset removes the previous audit history on purpose and is not a records-management or retention capability.
