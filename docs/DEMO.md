# Demonstration script

A walk through the whole demonstration with the people (accounts) involved. Everything is synthetic (`docs/DEMO_DATA.md`) and nothing leaves the machine: the "hosted model" is a deterministic fake, the refund writes one row to a fixture table, and "publishing" writes one undelivered row to an outbox.

**Setup.** Follow the README quick start, then open http://localhost:4000. Each demo account's password is the value of its `SEED_PASSWORD_*` variable in your `.env`. Use a separate browser profile (or a private window) for each person, so two people can be signed in at once. The landing page, About us, Contact and Limitations are public and show static text only. To sign in, use **Try the demo** or **Open demo** (or **Demo console** in the navigation): a sign-in dialog opens over the page, and signing in opens the Demo console, where every step that types a message starts. The **Sign in** link opens the standalone sign-in page instead, with the same result. Each view that shows data still needs a session, and the server checks it (and the role) on every call. About 15 minutes for everything; the first three sections take about 6.

## 1. Primary flow: an agent action that needs a person (refund)

1. **`demo-requester`** (the person the agent works for) types "Answer ticket TCK-1042". The gateway checks the agent, its purpose and its permission, and **allows** the read. Only the permitted fields come back. Open the request's audit timeline.
2. Type "Look up the HR record for EMP-001". It is **denied** (`DATASET_ACCESS_NOT_APPROVED`). Nothing from that dataset is returned, and nothing from it is in the audit trail. Open this timeline too.
3. Type "New refund £12.50 for TCK-1042". The decision is **REQUIRE_APPROVAL**. One approval task is created for the Business Owner. Nothing has run.
4. As `demo-requester`, try to approve it from **Approvals**. It is refused (`REQUESTER_CANNOT_APPROVE`): the person who asked cannot approve.
5. **`demo-business-owner`** opens **Approvals**, sees the redacted parameters and the request digest, and approves. The approval is bound to exactly those parameters, single-use, and expires.
6. As `demo-requester`, type "Check my refund". The agent executes. The commit point re-checks everything against the current state, consumes the approval and writes **one** row to `refund_requests_demo` with its evidence, in one transaction. The agent shows a minimal receipt (no amount). Ask again: the **same receipt** returns after a fresh authorization check, and the refund is not applied twice.
7. **`demo-auditor`** opens the timeline and **exports the evidence bundle** (`evidence-bundle/1`: redacted, labelled as an internal governance record).

*What to point at:* the reason codes, "allowed under configured policy" (never "compliant"), and that the same input gives the same decision.

## 2. A person changes the rules mid-flight (governance)

1. `demo-requester` types "New refund £6.00 for TCK-1046". It waits for the Business Owner.
2. **`demo-admin`** opens **Governance**, enters a reason for `SupportRefundAgent v1.0` and presses **Suspend**. The waiting request is denied at once (`AGENT_NOT_ACTIVE`), its task and approval are invalidated, all in one transaction with its audit events.
3. `demo-admin` presses **Resume**. The agent is active again; the denied request is **not** revived. A new request needs a new approval.
4. `demo-business-owner` can only ask: a **Suspension request** changes nothing until `demo-admin` or `demo-security-owner` applies it.

## 3. Secondary flow: a drafted reply and the outbox

1. As `demo-requester`, type "Draft a reply for TCK-1042". The agent reads the ticket through the governed read; then the **server** reserves the call, makes **one** call to the fake provider outside every lock and transaction, stores the result and releases it. The preview says "AI-generated draft. Requires human review before sending." "Show again" returns the same stored text and never calls the model again.
2. Type "Publish the draft". Publishing needs the Business Owner's approval of exactly this text. After approval, "check my publication" writes **one synthetic, undelivered row** to **Outbox**. Nothing is sent anywhere.
3. Open **Requests**: the hosted state is shown (in flight, completed and pending release, released, failed, outcome unknown, withheld).

## 4. Intentional behavior 2: the first release and later releases are treated differently

A hosted draft is stored when the provider answers. Its **first release** is the attempt that moves the request out of `RESULT_RECORDED`.
- If authorization is **confirmed denied** at that first release (for example the agent was suspended, a Permission was revoked, or the originating integration was retired), the output is **permanently withheld** (`OUTPUT_WITHHELD`). Resuming the agent later does not bring it back.
- If applicability **cannot be determined** at the first release, only that attempt is withheld (`POLICY_APPLICABILITY_UNKNOWN`). The result stays pending release, a review event is recorded for the Security Owner and Administrators, and a later complete recheck can release it. There is no manual release control.
- If the attempt fails for **infrastructure** reasons (a lock timeout, a deadlock, an audit write failure, a policy-engine exception), the attempt rolls back and nothing is withheld. A later attempt can release.
- After a **successful** release, a later denial withholds only **that attempt**. The status stays `EXECUTED` and the same stored bytes return when authorization is restored.
- If the response to the first release is lost, the first release has still happened: the next retrieval is a "later" one, with the later-release rule.

This is not an accident of implementation. It follows requirements 32.10, 32.13, 32.19 and 33.4 as resolved in design 3.7 (DES-B1). The other intentional behavior is on the Limitations page: a status lookup returns status only, while a matching retry of a committed local write may return the redacted receipt, never a second effect.

## 5. What never changes

- The model is called **at most once** per request: never by a retry, a status lookup, a release, a sweeper or a reconciliation.
- A request left `DISPATCHED` is treated as possibly sent. After the model timeout plus 15 s it becomes `OUTCOME_UNKNOWN`, even if a crash meant nothing was sent.
- The default provider is a deterministic fake. Nothing in this demonstration contacts a real AI provider.

## 6. Monitoring, the dashboard, and a read-only tool

1. Sign in as `demo-requester`, and ask three times "Look up the HR record for EMP-001". Each is a recorded denial.
2. Sign in as `demo-reviewer`, open **Monitoring**. Within about ten seconds an Alert appears for the repeated denials (3 in 10 minutes). It shows the threshold and the configuration version it applied, the Security Owner as owner, its evidence and a recommendation. Set it to Acknowledged. The Alert list for a quiet system says only that no configured check has fired.
3. Sign in as `demo-security-owner`: the Alert for data outside the approved scope offers **Suspend** (the existing governance path); as `demo-business-owner` it offers **Submit a Suspension Request**; `demo-reviewer` and `demo-auditor` see the Alert and no control. Nothing is suspended unless a person does it.
4. Sign in as `demo-admin`, change "denials needed" to 4 and save: a new configuration version, an audit event, and no decision, approval or permission changes. The Alert from step 2 still says it applied version 1.
5. **Dashboard**: the Recorded Inventory, the seeded demonstration integration with its recorded vendor, version and owner (EX-1, resolved in the seed under the approved fixture policy; it still says it was created by the operator seed), recorded policy denials beside the Alerts, and an Agent page ("Coven registry") with its scope ("Circle of reach"). Sign in as `demo-requester`: the same page shows only your own requests.
6. **Read-only MCP.** The operator issues a token (README, S5), an MCP client starts `apps/mcp` with `PGG_API_URL` and `PGG_MCP_TOKEN`, and `list_alerts_and_violations` returns the same Alert and the same recorded denials the page shows, limited to what that account may see.

## 7. Operations: maintenance and reset (operator only)

Not part of the on-screen demo. To show it on a disposable database, follow `docs/RESET.md`: `reset start` puts the environment in MAINTENANCE (every page shows a banner, and a new request, an approval decision or a release is refused with `ENVIRONMENT_RESET_IN_PROGRESS`), `maintenance exit` returns to service with nothing restarted, and a full reset gives a new generation whose first audit event records the reset. A reset removes the old audit history, which is acceptable only because the data is synthetic.

## 8. Say plainly

Read **Limitations** in the application (and the README section of the same name) before presenting. The seeded integration is demonstration data registered by the seed, not by a person through the application (EX-1 is resolved under the approved fixture policy, and the development database `pgg_dev` still holds the older row). Measured performance numbers do not exist yet (`docs/EVALUATION.md`).
