# PRD — Ridgeline Quote Approvals

Status: approved, no open questions · Date: 2026-12-04 · Next document: [RFC-001](../engineering/rfc-001-quote-approvals.md)

## 1. Problem

Ridgeline Industrial Supply (US$800M/year, 40,000 products, 3 warehouses) receives ~400 RFQs per week. Another team already turns each RFQ into a draft quote with AI.

The bottleneck is not typing: **~30% of quotes wait 4–6 h** for a regional manager to approve discounts over 15%. The approver gets the quote without context, checks price and stock by hand and, when out of office, nobody picks it up.

## 2. Goal

A service that takes draft quotes, applies pricing and stock, and routes them to the right person with everything resolved, so the human decision is fast. **A person still approves every quote.**

### Success metrics

| Metric | Today | Target |
|---|---|---|
| Draft → approval time (p50 / p90) for quotes that need an approver | 4–6 h | Measured from day 1; target to agree with Ridgeline |
| Quotes stuck because the approver is out | No data | 0 (automatic backup) |
| Quotes sent without human approval | No data | 0 |
| Actions without an audit record | No data | 0 |

## 3. Non-goals

- Changing the approval policy (thresholds are a business decision).
- Auto-approving any quote.
- Writing to SAP or to the reporting database.
- Generating drafts (the extraction team does that).
- A user interface (API only).

## 4. Users

| User | Who (sample data) | Needs |
|---|---|---|
| Quote specialist | S01, S02, S03 | See their quotes with the flags to review, and approve or reject them |
| Regional manager | U01 West, U02 Central, U03 East | See only what was routed to them, with price, discount and reason |
| Sales operations director | U04 | Receive quotes for managers who are out (backup) |
| VP of Sales | U05 | Approve discounts over 25% |
| Extraction team | System | Submit drafts without losing or duplicating them |
| Audit / operations | Ridgeline | Know who approved what and when; see service health |

## 5. Constraints

- SAP is the system of record and **is never written to**.
- Read-only reporting database, exported nightly at 02:00 Central.
- Read-only stock API, refreshed hourly, with intermittent failures (503).
- A person approves every quote before it reaches a customer.
- Full record of who approved what and when.

## 6. Business rules

Source: `data-pack/approval_rules.md`. Numeric values live in `config/approval_rules.json` (configurable without code changes).

**Pricing**
1. Contract price if one exists and is valid today; otherwise list price.
2. Expired contract → list price and a specialist flag.
3. `proposed_discount_pct` is applied on top of the line price.
4. Effective discount = 1 − (net total / total at list price).

**Routing (after specialist review)**

| Condition | Approver |
|---|---|
| Discount ≤ 15% **and** net total < US$25,000 | Specialist only |
| Discount > 15% and ≤ 25%, **or** net total ≥ US$25,000 | Regional manager for the customer's region |
| Discount > 25% | VP of Sales |

If the approver is out of office, route to their backup.

**Specialist flags** (the quote still moves forward, with the flag visible)
- Line with `extraction_confidence` < 0.85.
- Part out of stock in all 3 warehouses, or unknown to the API.
- Stock reading older than 24 h, or reporting export older than 36 h.
- Stock unavailable after retries are exhausted.
- Expired contract.

**Duplicates**: same `rfq_id` and same lines as a draft received in the last 24 h → `duplicate`, with `duplicate_of`, and no new approval request.

## 7. Functional requirements

| ID | Requirement |
|---|---|
| FR-1 | Receive a draft through the API and process it; receiving the same `draft_id` twice neither duplicates nor loses it. |
| FR-2 | Compute line price, net total, list total and effective discount from the reporting database. |
| FR-3 | Check stock through the API with a timeout and retries with backoff; when retries are exhausted, flag "stock unavailable" without blocking or guessing. |
| FR-4 | Route with the configurable rules, applying out-of-office backups. |
| FR-5 | Detect duplicates and mark them with `duplicate_of`. |
| FR-6 | List each user's queue and show a quote's detail. |
| FR-7 | Approve or reject (rejection requires a reason), in sequence: specialist → approver. |
| FR-8 | Record every action: who, what, when, status before and after. |
| FR-9 | Process the 10 sample drafts and write `outputs/routing_results.json` in the format from the brief. |
| FR-10 | Quote editing: **stub** (`501`). An edit reprices, reroutes, voids prior approvals and is audited. |
| FR-11 | On final approval, freeze an immutable snapshot of what was approved. The service does not send quotes: whoever sends one records it with `mark-sent` (status `sent`, audited). |

### Authorization

| Step | Who decides |
|---|---|
| Specialist | `prepared_by`; if out of office, their backup (chain from `approvers.csv`). |
| Approver | The approver fixed at routing (backup already applied); if that approver is out on the decision date, their backup may also decide, audited with `on_behalf_of`. |
| Upward escalation | Not allowed: only the routed approver decides. |

Identification: `X-User-Id` header checked against `approvers.csv` (stub; production: Ridgeline SSO/OIDC).

## 8. Non-functional requirements

| ID | Requirement |
|---|---|
| NFR-1 | No writes to SAP or the reporting database (the app role has only `SELECT` on `reporting`). |
| NFR-2 | Append-only audit log. |
| NFR-3 | Two simultaneous approvals of the same quote: one wins, the other gets `409`. |
| NFR-4 | Reproducible results: the processing date is injected (`NOW=2026-10-12T09:30-05:00`). |
| NFR-5 | No secrets in code or logs; configuration through environment variables. |
| NFR-6 | Approval rule tests: one per tier, backup and duplicate, with no database dependency. |

## 9. Sample set cases (processing date 2026-10-12 09:30 Central)

| Case | Where | Expected result |
|---|---|---|
| Duplicate | DQ-24110 = DQ-24102 | `duplicate`, `duplicate_of: DQ-24102` |
| Approver out of office | U02 (Central) out 10/12–10/16 | Goes to U04 |
| Low confidence | DQ-24105 line 3 (0.62), DQ-24109 line 3 (0.79) | Flag |
| Unknown part | RL120374 (DQ-24103) | Flag |
| Out of stock in all 3 warehouses | RL110322 (DQ-24108) | Flag |
| Stale stock | RL107944 (reading from 10/10) | Flag |
| Expired contract | DQ-24107 line 1 | List price + flag |
| Discount > 25% | DQ-24104 (30%) | VP (U05) |
| Reporting database | Exported 10/11 02:00 (31.5 h) | Not stale (36 h limit), but checked |

## 10. Decisions taken

| Decision | Choice | Why |
|---|---|---|
| Configurable rules | JSON at `RULES_PATH`, validated at startup | Simple for this scope; in production, a versioned and audited table |
| Database | PostgreSQL in Docker | Team preference; close to production |
| Missing or stale data | Flag and route anyway | A person decides; never block or guess |
| Review order | Sequential: specialist → approver | The policy says "after specialist review" |
| Lines and flags | jsonb inside `quotes` | They are a computed snapshot, never queried per line |
| Clock | Injected | Reproducibility and deterministic tests |
| Sending to the customer (Q1) | A: outside the service, with an approved snapshot and `mark-sent` | Solves exactly what the brief asks, with no extra infrastructure. See below |

### Q1 — sending to the customer (resolved)

| Option | What the service does | Outcome |
|---|---|---|
| **A. Record the send** | Freezes the approved snapshot; the sender calls `mark-sent` → `sent` | **Chosen.** One endpoint, one status. Measures draft → sent, catches approved-but-never-sent quotes, keeps what was approved |
| B. Send the email | Builds and sends the customer email | Rejected: no customer contacts in the data, outside the brief, adds risk |
| C. Publish `quote.approved` | Emits an event; another system sends | **Production path.** Works locally with a transactional outbox in Postgres, but adds infrastructure the brief does not ask for |

Without any of them, a quote would sit in `approved` with no record of whether, when or what reached the customer.

## 11. Open questions

None.

## 12. Acceptance criteria

- `outputs/routing_results.json` with the 10 drafts in order and in the brief's format.
- Configurable rules covered by tests (each tier, backup and duplicate).
- Pricing from the reporting database; stock from the API; nothing writes to SAP.
- Every action is in the audit log.
- Stock API failures and stale data are handled visibly, with retries before marking "unavailable".
- No quote reaches a customer without human approval.
