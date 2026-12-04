# Ridgeline Quote Approvals

A service that takes AI-generated draft quotes, prices them from the reporting database, checks stock through the stock API, and routes each one to the right approver, so quotes wait less for a regional manager. A person still approves every quote, and nothing is written to SAP.

More detail: [PRD](docs/product/prd.md) · [RFC-001](docs/engineering/rfc-001-quote-approvals.md) · [manual curl test cases](docs/testing/curl-test-cases.md)

## Repository

https://github.com/SebastianLuser/ridgeline-quote-approvals

## How to Run

Needs Node 26 or later, Docker, and Python 3.9 or later (only for the mock stock API).

```bash
npm install
docker compose up -d --wait        # Postgres 17 on 127.0.0.1:5433
```

Local, non-secret settings are in `scripts/dev-env.sh` (Git Bash: `source scripts/dev-env.sh`) and `scripts/dev-env.ps1` (PowerShell: `. .\scripts\dev-env.ps1`). Variables: `DATABASE_URL`, `DATABASE_ADMIN_URL` (only for `db:setup`), `STOCK_API_URL`, `RULES_PATH`, `NOW`, `PORT`.

```bash
npm run db:setup                   # load the reporting export into Postgres (resets everything)
PORT=8090 python data-pack/mock_stock_api.py   # in another terminal; PowerShell: $env:PORT=8090; python ...
npm run process                    # process the 10 sample drafts, writes outputs/routing_results.json
npm start                          # start the HTTP service on http://127.0.0.1:3000
```

Tests:

```bash
npm test                           # 127 unit tests, no Docker needed
npm run coverage                   # unit tests with a gate on src/domain (90% lines, 85% branches)
npm run test:integration           # 24 tests against Postgres, the mock stock API and the HTTP server
npm run check                      # type check + lint + unit tests with coverage
bash scripts/curl-cases.sh         # 107 curl checks against a running service (see docs/testing)
```

## Approach

**Flow.** `POST /drafts` (or `npm run process`) runs one pipeline per draft:

1. **Validate** the draft and return `200` with the stored result if the `draft_id` was already processed.
2. **Duplicate check**: same `rfq_id` and same lines (order ignored) as a draft received in the previous 24 h gives status `duplicate` with `duplicate_of`, and no approval request.
3. **Pricing** from the reporting database: the contract price if it is valid today, otherwise the list price (an expired contract also flags the line). The proposed discount is applied on top. The **effective discount** is `1 - net total / list total`.
4. **Stock** through one batched API call per draft, with retries.
5. **Flags** for the specialist: extraction confidence under 0.85, a part with no stock in any warehouse or unknown to the API, a stock reading older than 24 h, a reporting export older than 36 h, an expired contract, or stock unavailable.
6. **Routing** on the effective discount and the net total, then the backup rule if the approver is out of office.
7. **Save** the quote and its audit entries in one transaction.

| Condition | Approver |
|---|---|
| Discount 15% or less and net total under $25,000 | Specialist only |
| Over 15% up to 25%, or net total $25,000 or more | Regional manager of the customer's region |
| Over 25% | VP of Sales |

**Where the rules live.** `config/approval_rules.json` holds the tiers (in order, first match wins), the flag thresholds and the duplicate window. It is validated at startup, so a broken rules file stops the service instead of routing quotes. People and out-of-office dates come from the reporting database (`approvers`), not from code. Each tier maps to a role, so a change of thresholds is a config change.

**Review.** A specialist approves first (the person who prepared the quote, or their backup), then the routed approver if one is needed. Statuses: `pending_specialist`, `pending_approver`, `approved`, `rejected`, `sent`, `duplicate`. Endpoints: `POST /drafts`, `GET /quotes`, `GET /quotes/:id`, `POST /quotes/:id/approve|reject|mark-sent`, `GET /quotes/:id/audit`, `GET /health`, and `PATCH /quotes/:id` (stub, `501`).

**Audit.** Every action writes who, what, when, and the status before and after. Refused attempts are recorded as `access_denied`.

**What is stubbed, and what production would do**

| Stub | Production version |
|---|---|
| Identity is an `X-User-Id` header checked against the approvers table | Ridgeline SSO (OIDC), roles from the identity provider |
| Quote editing returns `501`. An edit would reprice, reroute, void earlier approvals and be audited | Implement it through the same pipeline |
| Sending to the customer is outside the service: an approved quote gets a frozen snapshot, and `mark-sent` records that someone sent it | An `approved` event through a transactional outbox to the system that sends |
| The reporting database is the CSV export loaded into Postgres | A read replica with a `SELECT`-only role |
| Stock API is a local mock | The real Ridgeline API with credentials from a secrets manager |
| Local Postgres uses trust auth on `127.0.0.1` so no password is shown | Managed Postgres, credentials from a secrets manager |
| The clock is fixed to `2026-10-12 09:30 Central` for the sample run | The real clock |

**Judgment calls to confirm with Ridgeline**

- A duplicate is stored with `net_total`, `effective_discount_pct` and `approver_id` as `null`: it is not priced and has no approval request.
- `approver_id` is `null` for `specialist_only` quotes, because nobody approves after the specialist.
- If no approver can be found (every backup is out of office, or no manager exists for the region), the quote is flagged and left unassigned for a person to resolve. Nobody can approve it meanwhile.
- The preparer of a quote may also approve its specialist step. The policy does not forbid it.
- A tier uses the **effective** discount, as the policy defines it. A proposed 22% can be a 26.22% effective discount once contract prices apply, which moves DQ-24103 to the VP, and a proposed 12% becomes 15.38% for DQ-24107.

**The one decision that matters most.** A data problem never blocks a quote and is never guessed: low confidence, stale or missing stock, an expired contract or an old export becomes a visible flag on the quote, and the quote is routed anyway. The service prepares the decision and a person always makes it. Blocking would put the delay back that this project removes, and guessing would put wrong numbers in front of an approver.

## Reliability

**Stock API down or failing.** Each draft makes one call with a 2 s timeout, up to 4 attempts, exponential backoff starting at 200 ms with jitter, and respects `retry_after_seconds` (capped at 4 s). Network errors, timeouts, `5xx`, `408`, `429` and malformed bodies are retried; other `4xx` are not. When attempts run out, the quote gets the flag `stock unavailable after retries` and is routed normally. It is not blocked, and no stock is guessed. With the mock stopped this takes about 1.5 s per draft.

**Stale data.** A stock reading older than 24 h flags that line (DQ-24104 and DQ-24109 use `RL107944` from 10 October). A reporting export older than 36 h flags the whole quote; the sample export is 31.5 h old, so it passes. `GET /health` shows the export age and whether the stock API answers.

**Duplicates and lost quotes.** Duplicates are found by `rfq_id` plus a hash of the sorted lines within 24 h (DQ-24110 is a duplicate of DQ-24102). Submitting the same `draft_id` twice returns the stored result, and a concurrent insert is resolved by the primary key, so drafts are neither duplicated nor lost.

**Double approvals.** A decision is a conditional `UPDATE ... WHERE status = <expected>` plus a unique row per step, in one transaction. Two simultaneous approvals give one `200` and one `409`, and one approval row.

**Roles.** The specialist step is allowed to the quote's specialist (or their backup when out of office); the approver step to the routed approver (or their backup when out). Everyone else gets `403`, and the attempt is audited. Only specialists can submit drafts. At database level the service role can only read `reporting`, and can only insert into `audit_log` and `approvals`, so a bug cannot rewrite history or the SAP-derived data. Production would use SSO and roles from the identity provider.

**Tests.** 127 unit tests (every tier and its boundaries, the backup approver and backup cycles, duplicates, pricing, flags, stock retries, authorization), 24 integration tests against real Postgres, the mock stock API and HTTP (the 10 samples, concurrency, stock down, stale export, database permissions), and 107 curl checks. Unit coverage on `src/domain`: 99.6% lines, 96.5% branches.

## Production

```mermaid
flowchart LR
  subgraph Ridgeline network
    SAP[(SAP, system of record)] -->|nightly export, existing| REPDB[(Reporting DB, read replica)]
    STOCKAPI[Stock API, Ridgeline IT]
    IDP[SSO / OIDC]
  end
  subgraph Quote approvals
    SVC[Service, 2+ containers] --> PG[(Managed Postgres: app schema)]
    SVC --> OUTBOX[[Outbox to event bus]]
  end
  EXT[Extraction service] --> SVC
  SVC -->|read only| REPDB
  SVC -->|read only| STOCKAPI
  SVC --> IDP
  OUTBOX -->|quote.approved| SENDER[Quote sending system]
  SENDER -->|mark-sent / quote.sent| SVC
```

- **Deployment and SAP.** Stateless containers behind a load balancer, with a managed Postgres for the quotes, approvals and audit log. The service only reads: a `SELECT`-only role on a replica of the nightly reporting export, and the read-only stock API. It never connects to SAP, so no SAP write approval is needed. Reporting data keeps arriving through the existing nightly export.
- **What to monitor.** Time from draft to approval and from approval to sent (p50 and p90, by tier and region); quotes waiting per approver and how long; stock API retry rate and how often retries run out; reporting export age; approved quotes with no `sent` after a set time; `403` and `409` rates; errors and latency per endpoint.
- **Changing rules without a release.** Move the rules from the JSON file into a versioned table edited through an admin endpoint that validates the same schema as startup. Every change is audited (who, what, when), takes effect without a deploy, and each quote stores the rules version it was routed with. Approver names and out-of-office dates already come from data, not code.
- **With two more weeks.** The real edit flow (reprice, reroute, void approvals); SSO and roles; the outbox and event bus with a sending confirmation; reminders and escalation for approvals that sit too long; a rules admin endpoint; a small review screen; an admin action to reassign a quote with no available approver.
