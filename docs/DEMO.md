# Demonstration notes (S4 and S5 parts)
This file grows with the slices; the full demo script arrives with task 30. The S4 part below is the asymmetry that the limitations view must also state (R25.4).

## Intentional behavior 2: the first release and later releases are treated differently
A hosted draft is stored when the provider answers. Its **first release** is the attempt that moves the request out of `RESULT_RECORDED`.
- If authorization is **confirmed denied** at that first release (for example the agent was suspended, a Permission was revoked, or the originating integration was retired), the output is **permanently withheld** (`OUTPUT_WITHHELD`). Resuming the agent later does not bring it back.
- If applicability **cannot be determined** at the first release, only that attempt is withheld (`POLICY_APPLICABILITY_UNKNOWN`). The result stays pending release, a review event is recorded for the Security Owner and Administrators, and a later complete recheck can release it. There is no manual release control.
- If the attempt fails for **infrastructure** reasons (a lock timeout, a deadlock, an audit write failure, a policy-engine exception), the attempt rolls back and nothing is withheld. A later attempt can release.
- After a **successful** release, a later denial withholds only **that attempt**. The status stays `EXECUTED` and the same stored bytes return when authorization is restored.
- If the response to the first release is lost, the first release has still happened: the next retrieval is a "later" one, with the later-release rule.

This is not an accident of implementation. It follows requirements 32.10, 32.13, 32.19 and 33.4 as resolved in design 3.7 (DES-B1).

## What never changes
- The model is called **at most once** per request: never by a retry, a status lookup, a release, a sweeper or a reconciliation.
- A request left `DISPATCHED` is treated as possibly sent. After the model timeout plus 15 s it becomes `OUTCOME_UNKNOWN`, even if a crash meant nothing was sent.
- The default provider is a deterministic fake. Nothing in this demonstration contacts a real AI provider.
## S5: see the monitor work, then read the same facts from a tool
1. Sign in as `demo-requester`, and ask three times "Look up the HR record for EMP-001". Each is a recorded denial.
2. Sign in as `demo-reviewer`, open **Monitoring**. Within about ten seconds an Alert appears for the repeated denials (3 in 10 minutes). It shows the threshold and the configuration version it applied, the Security Owner as owner, its evidence and a recommendation. Set it to Acknowledged. The Alert list for a quiet system says only that no configured check has fired.
3. Sign in as `demo-security-owner`: the Alert for data outside the approved scope offers **Suspend** (the existing governance path); as `demo-business-owner` it offers **Submit a Suspension Request**; `demo-reviewer` and `demo-auditor` see the Alert and no control. Nothing is suspended unless a person does it.
4. Sign in as `demo-admin`, change "denials needed" to 4 and save: a new configuration version, an audit event, and no decision, approval or permission changes. The Alert from step 2 still says it applied version 1.
5. **Dashboard**: the Recorded Inventory, "Owner not recorded" and "Version not recorded" for the legacy seeded integration (EX-1, which still blocks the final submission), recorded policy denials beside the Alerts, and an Agent page ("Coven registry") with its scope ("Circle of reach"). Sign in as `demo-requester`: the same page shows only your own requests.
6. **Read-only MCP.** The operator issues a token (README, S5), an MCP client starts `apps/mcp` with `PGG_API_URL` and `PGG_MCP_TOKEN`, and `list_alerts_and_violations` returns the same Alert and the same recorded denials the page shows, limited to what that account may see.
