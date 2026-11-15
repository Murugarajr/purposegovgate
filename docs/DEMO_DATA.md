# Demonstration data statement (R24)

Everything PurposeGovGate stores, shows and exports in this repository is **synthetic**. It contains no real personal data, no real credentials and no real customer information. This document says what the data is, where it comes from, and how far that statement can be relied on.

## What the data is

The only source is `config/governance.seed.json`, loaded into an empty environment by `operator seed` (and again by every environment reset). It holds:

| Part | Content |
|---|---|
| Accounts | eight demo accounts, `demo-admin`, `demo-requester`, `demo-business-owner`, `demo-data-owner`, `demo-security-owner`, `demo-legal-owner`, `demo-reviewer`, `demo-auditor`. Display names end in "(synthetic)". **No password is in the repository**: each is generated into the git-ignored `.env` (`npm run gen:secrets`), or at random for each automated test run, and only its hash is stored |
| Governance records | two vendors (a model vendor and `PurposeGovGate Demo`, which supplies the integration), one model, one use case, one agent (`SupportRefundAgent v1.0`), one integration (`Support & Refund Demo Integration`, version `1.0.0-demo`, owned by the demo Business Owner account, described as seeded demonstration data and not a real registration), five datasets, three tools (refund request, draft response, publish message), five permissions and two policy rules. All are invented |
| `support_tickets_demo` | 4 tickets. Customer addresses use `example.test`, a reserved top-level domain that cannot belong to a real person (RFC 2606). The tickets describe invented problems, for example a damaged item and a 12.50 GBP refund |
| `product_kb_demo` | 3 invented knowledge-base articles |
| `hr_records_demo` | 3 invented employee rows. The application role cannot read this table at all, and the operator role can only insert into it. Their salary-band and note fields carry marker strings (`PROHIBITED-MARKER`, `RESTRICTED-MARKER`). Tests search every response, log, audit event, export and alert for those markers to prove protected values do not leak |

**Known cosmetic limitation.** The seed file's own `label` field, which is stored with the configuration, still describes an early slice ("slice S2 subset"). It is historical wording in the data, not a statement about the current content. It has not been edited because changing it would change the recorded configuration digest.

## What the demonstration does with it

- **Money.** The refund flow writes one row to `refund_requests_demo` (a synthetic table) and nothing else. No payment provider is contacted or integrated (R24.3).
- **Messages.** "Publishing" a draft writes one synthetic, undelivered row to the Demonstration Outbox. Nothing is sent to anyone (R24.4).
- **The model.** The "hosted model" is a deterministic fake that makes no network call. A live provider is an optional task that has not been implemented or authorized; if one were configured by a person, only the typed ticket id, subject, summary and the requester's bounded instructions would be sent, never the customer address, the conversation, HR data or any credential.
- **Labels.** Every screen that shows demonstration data says it is synthetic, and exports and evidence bundles are labelled as synthetic internal governance records (R24.2).
- **Deployment and destructive operations** are never executed against a real or production system (R24.5).

## How far this statement goes

The data is synthetic **by construction and by review**: it was written for this project and reviewed by a person. There is no automated scan for personal data, and none is claimed. `npm run check:secrets` looks for credentials in tracked files; it does not look for personal information. If you load your own data into an environment, this statement no longer applies to that environment.

Test runs create their own throwaway databases and random secrets, and they do not touch the development database.
