# RFC-001 — Quote Approvals Service

Status: proposed · Date: 2026-12-04 · Implements: [PRD](../product/prd.md)

## 1. Summary

A Node.js service that takes draft quotes, prices them from the reporting database, checks stock through the stock API, routes them for approval with configurable rules, and records every action. It never writes to SAP or to the reporting database. A person approves every quote.

## 2. Architecture

```mermaid
flowchart LR
  EXT[Extraction team] -->|POST /drafts| API
  CLI[CLI: process samples] --> PIPE
  subgraph Service
    API[HTTP API] --> PIPE[processDraft]
    API --> REVIEW[review: approve / reject / mark-sent]
    PIPE --> RULES[(config/approval_rules.json)]
  end
  PIPE -->|SELECT only| REP[(Postgres schema reporting<br/>copy of nightly export)]
  PIPE -->|GET, retries| STOCK[Stock API]
  PIPE --> APP[(Postgres schema app<br/>quotes, approvals, audit_log)]
  REVIEW --> APP
  PIPE -->|CLI only| OUT[outputs/routing_results.json]
```

### Stack

| Layer | Choice | Notes |
|---|---|---|
| Runtime | Node 26, TypeScript run natively (type stripping) | No build step. Erasable syntax only: no `enum`, no parameter properties |
| HTTP | `node:http` | 9 routes; no framework |
| Database | PostgreSQL 17 in Docker (`docker-compose.yml`, `127.0.0.1:5433`) | Client: `pg` (Node has no built-in Postgres client) |
| Stock client | `fetch` + `AbortSignal.timeout` | Retries with exponential backoff |
| Tests | `node:test` + `node:assert` | Rule tests are pure and need no database |

### Project architecture

Three layers plus entry points. Dependencies point inward only.

```mermaid
flowchart TB
  ENTRY["Entry points<br/>src/http/server.ts · src/cli/*"] --> APPL
  APPL["Application<br/>src/app/process-draft.ts · src/app/review.ts"] --> DOMAIN
  APPL --> PORTS
  ADAPT["Adapters<br/>src/adapters/*"] -. implements .-> PORTS["Ports (types)<br/>src/app/ports.ts"]
  ENTRY --> ADAPT
  DOMAIN["Domain (pure)<br/>src/domain/*"]
```

| Layer | Folder | Does | Must not |
|---|---|---|---|
| Domain | `src/domain/` | Pricing, routing, backup resolution, duplicate fingerprint, flags. Plain data in, plain data out | Import `pg`, `fetch`, `node:fs`, the clock or env vars |
| Application | `src/app/` | Orchestrates one use case: load data through ports, call the domain, persist, audit, in one transaction | Know about HTTP or SQL text |
| Ports | `src/app/ports.ts` | Interfaces: `ReportingRepo`, `QuoteRepo`, `StockClient`, `Clock` | Contain logic |
| Adapters | `src/adapters/` | Postgres repos, stock HTTP client with retries | Contain business rules |
| Entry points | `src/http/`, `src/cli/` | Parse input, authenticate, map errors to status codes, wire adapters (composition root) | Contain business rules |

Why: the approval rules are the part that must be right and must be tested; keeping them pure makes them testable with no database, network or clock.

### Layout

```
config/approval_rules.json     business rules (RULES_PATH)
db/schema.sql                  DDL for schemas reporting and app
src/config.ts                  env vars + rules loading and validation
src/domain/                    pricing.ts, routing.ts, approvers.ts, duplicates.ts, flags.ts, money.ts
src/app/                       ports.ts, process-draft.ts, review.ts, errors.ts
src/adapters/                  stock-client.ts, reporting-repo.ts, quote-repo.ts, db.ts
src/http/server.ts             routes, auth header, error mapping
src/cli/                       load-reporting.ts, process-samples.ts
test/unit/                     domain and stock-client tests (no I/O)
test/integration/              Postgres + mock stock API + HTTP
test/fixtures/                 small hand-made data sets
```

## 3. Configuration

### Environment variables

| Variable | Example (local) | Purpose |
|---|---|---|
| `DATABASE_URL` | `postgres://ridgeline@127.0.0.1:5433/ridgeline` | Postgres connection (no password locally: trust auth bound to 127.0.0.1) |
| `STOCK_API_URL` | `http://127.0.0.1:8090` | Stock API base URL |
| `RULES_PATH` | `config/approval_rules.json` | Business rules file |
| `NOW` | `2026-10-12T09:30:00-05:00` | Processing clock; unset = real time |
| `PORT` | `3000` | HTTP port |

### `config/approval_rules.json`

```json
{
  "schema_version": 1,
  "approval_tiers": [
    { "tier": "vp", "approver_role": "vp_sales", "approver_scope": "global",
      "discount_pct_over": 25, "net_total_usd_at_least": null },
    { "tier": "regional_manager", "approver_role": "regional_manager", "approver_scope": "customer_region",
      "discount_pct_over": 15, "net_total_usd_at_least": 25000 }
  ],
  "specialist_flags": {
    "min_extraction_confidence": 0.85,
    "max_stock_age_hours": 24,
    "max_reporting_export_age_hours": 36
  },
  "duplicate_window_hours": 24
}
```

- Tiers are evaluated **in order; the first match wins**. A tier matches when the effective discount is strictly over `discount_pct_over`, **or** the net total is at least `net_total_usd_at_least` (`null` = not used). No match → `specialist_only`.
- Boundaries: 15.00% → specialist only; 25.00% → regional manager; $25,000.00 → regional manager.
- The file is validated at startup. Missing keys, wrong types or an unknown `approver_role` stop the service with a clear error. A broken rules file must never route quotes.

## 4. Data model

```sql
CREATE SCHEMA reporting;   -- copy of the nightly export; the app role gets SELECT only
CREATE TABLE reporting.products        (part_number text PRIMARY KEY, description text, category text, unit text,
                                        list_price numeric(12,2) NOT NULL, status text, replaced_by text, primary_warehouse text);
CREATE TABLE reporting.customers       (customer_id text PRIMARY KEY, name text, region text NOT NULL, pricing_tier text);
CREATE TABLE reporting.contract_prices (customer_id text, part_number text, contract_price numeric(12,2) NOT NULL,
                                        valid_from date NOT NULL, valid_to date NOT NULL);
CREATE TABLE reporting.approvers       (approver_id text PRIMARY KEY, name text, role text NOT NULL, region text,
                                        backup_approver_id text, out_of_office_from date, out_of_office_to date);
CREATE TABLE reporting.export_metadata (exported_at timestamptz NOT NULL);

CREATE SCHEMA app;
CREATE TABLE app.quotes (
  draft_id               text PRIMARY KEY,
  rfq_id                 text NOT NULL,
  customer_id            text NOT NULL,
  prepared_by            text NOT NULL,
  created_at             timestamptz NOT NULL,
  proposed_discount_pct  numeric(5,2) NOT NULL,
  lines_fingerprint      text NOT NULL,
  routing_status         text NOT NULL CHECK (routing_status IN ('specialist_only','approver_required','duplicate')),
  status                 text NOT NULL CHECK (status IN ('pending_specialist','pending_approver','approved','rejected','sent','duplicate')),
  list_total             numeric(12,2),
  net_total              numeric(12,2),
  effective_discount_pct numeric(5,2),
  specialist_id          text,           -- prepared_by after backup resolution
  approver_id            text,           -- after backup resolution
  original_approver_id   text,           -- before backup resolution
  duplicate_of           text REFERENCES app.quotes(draft_id),
  lines                  jsonb NOT NULL, -- priced lines with stock reading
  flags                  jsonb NOT NULL DEFAULT '[]',
  approved_snapshot      jsonb,          -- frozen at final approval
  raw_draft              jsonb NOT NULL,
  version                int NOT NULL DEFAULT 1,
  processed_at           timestamptz NOT NULL
);
CREATE INDEX quotes_duplicate_idx ON app.quotes (rfq_id, lines_fingerprint, created_at);
CREATE INDEX quotes_queue_idx     ON app.quotes (status, approver_id);

CREATE TABLE app.approvals (
  draft_id     text NOT NULL REFERENCES app.quotes(draft_id),
  step         text NOT NULL CHECK (step IN ('specialist','approver')),
  user_id      text NOT NULL,
  on_behalf_of text,
  decision     text NOT NULL CHECK (decision IN ('approved','rejected')),
  comment      text,
  decided_at   timestamptz NOT NULL,
  UNIQUE (draft_id, step)               -- a step is decided once
);

CREATE TABLE app.audit_log (
  id            bigserial PRIMARY KEY,
  draft_id      text,
  actor_id      text NOT NULL,          -- user id or 'system'
  action        text NOT NULL,
  status_before text,
  status_after  text,
  details       jsonb NOT NULL DEFAULT '{}',
  at            timestamptz NOT NULL
);
CREATE INDEX audit_draft_idx ON app.audit_log (draft_id, at);
-- Append-only: the app role gets INSERT and SELECT, never UPDATE or DELETE.
```

## 5. Processing pipeline (`processDraft`)

1. **Idempotency.** If `draft_id` already exists, return the stored result (`200`). Nothing is reprocessed.
2. **Duplicate check.** `lines_fingerprint` = SHA-256 of the sorted `part_number:quantity:unit` lines. A draft is a duplicate when a non-duplicate quote has the same `rfq_id` and fingerprint and a `created_at` within `duplicate_window_hours` before it. A duplicate is stored with `status = duplicate` and `duplicate_of`, gets no pricing, no approver and no flags, and creates no approval request.
3. **Reporting freshness.** If `NOW − exported_at` exceeds `max_reporting_export_age_hours`, add a quote-level flag.
4. **Pricing**, per line:
   - Valid contract (`valid_from ≤ today ≤ valid_to`) → contract price. Expired contract only → list price + flag. None → list price.
   - Part missing from `reporting.products` → flag; the line is excluded from totals.
   - `line_net = quantity × line_price × (1 − proposed_discount_pct / 100)`; `line_list = quantity × list_price`.
   - Totals are summed unrounded and rounded to 2 decimals once. `effective_discount_pct = round((1 − net_total / list_total) × 100, 2)`.
5. **Stock**: one batch call per draft, `GET /v1/stock?part_numbers=…`.
   - Up to 4 attempts, `timeout_ms` 2000 per attempt. Retry on 503, timeout or network error. Wait `max(200 ms × 2^(attempt−1) + jitter, retry_after_seconds)`, capped at 4000 ms.
   - Per line: total of 0 across warehouses → flag "out of stock in all warehouses"; listed in `not_found` → flag "part not found in stock API"; `as_of` older than `max_stock_age_hours` → flag "stale stock reading".
   - Retries exhausted → one quote-level flag (`line: null`) "stock unavailable after retries". The quote is still routed.
6. **Confidence.** `extraction_confidence` < `min_extraction_confidence` → line flag.
7. **Routing.** First matching tier (section 3). Approver: `vp_sales` (global) or the `regional_manager` of the customer's region. Then backup resolution (section 7).
8. **Persist** the quote and audit entries (`draft_received`, then `quote_routed` or `duplicate_detected`) in one transaction. Initial status: `pending_specialist`.

Stale or missing data never blocks a quote and is never guessed: it becomes a flag the specialist sees.

## 6. Workflow

```mermaid
stateDiagram-v2
  [*] --> duplicate
  [*] --> pending_specialist
  pending_specialist --> pending_approver: specialist approves (approver_required)
  pending_specialist --> approved: specialist approves (specialist_only)
  pending_approver --> approved: approver approves
  pending_specialist --> rejected
  pending_approver --> rejected
  approved --> sent: mark-sent
```

- Every transition runs in one transaction: conditional `UPDATE app.quotes … WHERE draft_id = $1 AND status = $expected` (0 rows → `409`), `INSERT` into `app.approvals`, `INSERT` into `app.audit_log`.
- Reaching `approved` writes `approved_snapshot` (lines, totals, discount, approvers).
- Editing is a stub (`501`). A real edit would reprice and reroute through `processDraft`, delete nothing, void prior approvals with an audited `approvals_voided` action, and return the quote to `pending_specialist`.

## 7. Authorization

Identity: `X-User-Id` header, looked up in `reporting.approvers`. Unknown or missing → `401`.

| Action | Allowed user |
|---|---|
| Specialist step (approve / reject in `pending_specialist`) | `specialist_id`, or its backup if `specialist_id` is out of office on the decision date |
| Approver step (approve / reject in `pending_approver`) | `approver_id`, or its backup if `approver_id` is out of office on the decision date |
| `mark-sent` | Same rule as the specialist step |
| Read (`GET`) | Any known user |

- When a backup decides, `on_behalf_of` holds the assigned user, in `approvals` and in the audit log.
- **Backup resolution**: follow `backup_approver_id` while the user is out of office on the date (inclusive range), with a visited set. A cycle (S01 → S02 → S03 → S01) or a missing backup leaves the step unassigned and adds a flag; a person resolves it.
- Denied attempts return `403` and are audited (`access_denied`).
- Production: Ridgeline SSO (OIDC) issues the identity; roles come from the IdP, not from a header.

## 8. API

| Method and path | Body | Success | Errors |
|---|---|---|---|
| `POST /drafts` | Draft JSON as in `draft_quotes.json` | `201` routing result; `200` if `draft_id` exists | `422` invalid draft |
| `GET /quotes?status=&mine=true` | — | `200` list (summary) | `401` |
| `GET /quotes/:id` | — | `200` quote with lines, flags, approvals | `401`, `404` |
| `POST /quotes/:id/approve` | `{ "comment"?: string }` | `200` quote | `401`, `403`, `404`, `409` |
| `POST /quotes/:id/reject` | `{ "reason": string }` | `200` quote | `401`, `403`, `404`, `409`, `422` |
| `POST /quotes/:id/mark-sent` | `{ "channel": string, "reference"?: string }` | `200` quote | `401`, `403`, `404`, `409`, `422` |
| `PATCH /quotes/:id` | — | — | `501` (stub) |
| `GET /quotes/:id/audit` | — | `200` audit entries | `401`, `404` |
| `GET /health` | — | `200` database, stock API and reporting export age | `503` if the database is down |

Errors use `{ "error": "<code>", "message": "<text>" }`. No stack traces or SQL in responses.

## 9. Output: `outputs/routing_results.json`

`npm run process` loads the reporting export, processes the 10 drafts in file order through `processDraft`, and writes one object per draft with `draft_id`, `status` (= `routing_status`), `net_total`, `effective_discount_pct`, `approver_id`, `specialist_review_flags` (= `flags`) and `duplicate_of`.

## 10. Testing

### Strategy

| Level | Folder | Runs against | Needs Docker | Command |
|---|---|---|---|---|
| Unit | `test/unit/` | Domain functions; stock client with a stubbed `fetch` | No | `npm test` |
| Integration | `test/integration/` | Real Postgres (`ridgeline_test` database), real mock stock API (`data-pack/mock_stock_api.py` spawned on a free port), HTTP server on a free port | Yes | `npm run test:integration` |
| End-to-end check | `test/integration/sample-run.test.ts` | Full run over the 10 sample drafts | Yes | Part of `test:integration` |

Framework: `node:test` + `node:assert/strict`. No test dependencies.

### Unit tests (approval rules — the brief's required set, and more)

| Test | Covers |
|---|---|
| Specialist only | 8% discount, net < $25,000 → `specialist_only` |
| Regional manager by discount | 20% → manager of the customer's region |
| Regional manager by net total | 5%, net ≥ $25,000 → manager of the customer's region |
| VP | 30% → U05 |
| Tier boundaries | 15.00% → specialist only; 25.00% → manager; $25,000.00 → manager |
| Backup approver | U02 out 2026-10-12..16 → U04; U02 back on 2026-10-17 → U02 |
| Backup cycle | S01 → S02 → S03 → S01 all out → unassigned + flag |
| Duplicate | Same `rfq_id` and lines within 24 h → `duplicate_of`; line order ignored; after 24 h or a different quantity → not a duplicate |
| Pricing | Valid contract; expired contract → list price + flag; no contract → list price; effective discount math |
| Flags | Confidence 0.62 and 0.79 flagged, 0.88 and 0.91 not; stale stock; out of stock; not found; stale export |
| Stock retries | Stubbed `fetch`: 503, 503, 200 → success after 3 attempts; 4 × 503 → quote-level flag; timeout counts as a failure |
| Rules validation | Missing key, wrong type, unknown role → startup error |

The clock is a parameter, so date tests are deterministic.

### Integration tests

| Test | Covers |
|---|---|
| Sample run | The 10 drafts produce the expected `status`, `approver_id`, `duplicate_of` and flag reasons (DQ-24110 → DQ-24102; U02 → U04; DQ-24104 → U05) |
| Idempotent ingest | `POST /drafts` twice with the same `draft_id` → one row, second call `200` |
| Approval flow | Specialist approves → `pending_approver`; approver approves → `approved`, `approved_snapshot` written; `mark-sent` → `sent` |
| Authorization | No header → `401`; another specialist → `403`, audited; backup of an out-of-office approver → allowed with `on_behalf_of` |
| Double approval | Two concurrent approvals of the same step → one `200`, one `409`; one row in `approvals` |
| Audit | Every transition writes one audit row with `status_before` and `status_after`; the app role cannot `UPDATE` or `DELETE` `audit_log` |
| Stock API down | Mock with `MOCK_FAILURE_RATE=1` → quotes are routed with "stock unavailable after retries" |
| No writes to reporting | `INSERT` into `reporting.*` with the app role fails |

Each integration run recreates the `app` schema in `ridgeline_test`, so runs are independent.

### Coverage

- Tool: Node's built-in coverage (`--experimental-test-coverage`), no extra dependency.
- Gate on the domain, where the rules live: `--test-coverage-include='src/domain/**' --test-coverage-lines=90 --test-coverage-branches=85`. The command fails under the threshold.
- The full report (all of `src/`) is printed on every run but not gated: adapters are covered by integration tests, which need Docker.

### Commands

| Script | Runs |
|---|---|
| `npm test` | `node --test test/unit` |
| `npm run test:integration` | `node --test --test-concurrency=1 "test/integration/**/*.test.ts"` |
| `npm run coverage` | Unit tests with the domain coverage gate |
| `npm run check` | `tsc --noEmit` + `biome check` + `npm run coverage` |

## 11. Code standards

### Language and tooling

| Topic | Standard |
|---|---|
| Language | All code, comments, identifiers and docs in English |
| TypeScript | Node runs `.ts` natively, which strips types without checking them, so `tsc --noEmit` is the type check. `tsconfig.json`: `strict`, `noUncheckedIndexedAccess`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`, `noEmit` |
| Lint and format | Biome (`biome check`), one tool for both. The project hook formats edited files with it automatically |
| Dependencies | Runtime: `pg`. Dev: `typescript`, `@biomejs/biome`, `@types/node`, `@types/pg`. Anything else needs a reason in the PR |
| Commits | Conventional Commits: `<type>(<scope>): <summary>`, types `feat`, `fix`, `test`, `docs`, `chore`, `refactor`. One logical change per commit |
| Branches | One branch per feature, named `<type>/<kebab-scope>` (e.g. `feat/approval-routing`), cut from `main` and merged back with `git merge --no-ff` once its tests pass, so each feature stays visible in history |

### Delivery plan (branches, in order)

| # | Branch | Delivers |
|---|---|---|
| 1 | `docs/prd-and-rfc` | PRD, RFC, docs index, Docker Compose for Postgres, chat log setup |
| 2 | `chore/project-setup` | `package.json`, `tsconfig.json`, Biome, `db/schema.sql`, `config/approval_rules.json` + validation, `load-reporting` CLI |
| 3 | `feat/pricing-and-stock` | Pricing, flags, stock client with retries, unit tests |
| 4 | `feat/approval-routing` | Tiers, backup resolution, duplicates, unit tests (the brief's required set) |
| 5 | `feat/process-drafts` | `processDraft`, Postgres repos, audit, `npm run process` → `outputs/routing_results.json` |
| 6 | `feat/review-api` | HTTP API, `X-User-Id` auth, approve / reject / mark-sent, `501` edit stub |
| 7 | `test/integration` | Integration tests and the sample-run check |
| 8 | `docs/readme` | README with the brief's six headings and the Mermaid diagram |

### Code rules

| Rule | Detail |
|---|---|
| Naming | Files `kebab-case.ts`; functions and variables `camelCase`; types `PascalCase`. External contracts (API bodies, DB columns, JSON config, output file) use `snake_case`, matching the data pack and the brief |
| No `any` | Use `unknown` and narrow it at the boundary |
| Validate at the boundary | Draft bodies, request bodies, env vars and the rules file are validated where they enter; inner code trusts typed data |
| Money | DB: `numeric(12,2)`. Code: compute unrounded, round once with `roundMoney()` in `src/domain/money.ts`. Discounts are percentages with 2 decimals |
| Time | Timestamps are `timestamptz` / ISO 8601 with offset. Business dates (contract validity, out of office) are computed in `America/Chicago`. Code never calls `new Date()` directly: it gets a `Clock` |
| Errors | The domain returns flags, not exceptions, for expected data problems. The application throws typed errors (`NotFound`, `Forbidden`, `Conflict`, `Invalid`) that the HTTP layer maps to status codes. Responses never include stack traces or SQL |
| SQL | Parameterized queries only (`$1`, `$2`); no string concatenation |
| Transactions | One use case = one transaction: state change, approval row and audit row commit together or not at all |
| Logging | One JSON line per event to stdout with `draft_id` and `actor_id`. No secrets, no full customer data |
| Comments | Only the why the code cannot show. A known shortcut gets `// shortcut: <limit>, <when to upgrade>` |
| Functions | Small and single-purpose; domain functions take every input as a parameter |

## 12. Production

```mermaid
flowchart LR
  subgraph Ridgeline network
    SAP[(SAP, system of record)] -->|nightly export, existing| REPDB[(Reporting DB, read replica)]
    STOCKAPI[Stock API, Ridgeline IT]
    IDP[SSO / OIDC]
  end
  subgraph Quote approvals
    SVC[Service, 2+ containers] --> PG[(Managed Postgres: app schema)]
    SVC --> OUTBOX[[Outbox → event bus]]
  end
  EXT[Extraction service] --> SVC
  SVC -->|read only| REPDB
  SVC -->|read only| STOCKAPI
  SVC --> IDP
  OUTBOX -->|quote.approved| SENDER[Quote sending system]
  SENDER -->|mark-sent / quote.sent| SVC
```

- **No SAP writes.** The service reads the reporting replica with a `SELECT`-only role and the stock API. SAP keeps being fed by its existing processes.
- **Monitoring.** Draft → approval and approval → sent time (p50/p90, by tier and region); quotes waiting per approver; stock API retry rate and exhaustion count; reporting export age; quotes in `approved` without `sent` after N hours; `403` rate.
- **Changing rules without a release.** Rules move from the JSON file to a versioned `approval_rules` table edited through an admin endpoint, with audit and a validation step; each quote stores the `rules_version` it was routed with.
- **Sending (PRD Q1, option C).** A transactional outbox: the approve transaction also inserts a `quote.approved` row; a dispatcher publishes it to the event bus (SNS, EventBridge or Kafka). The sending system confirms with `mark-sent` or a `quote.sent` event. Locally this is not built: `mark-sent` covers the brief.
- **With two more weeks.** Real edit flow (reprice, reroute, void approvals); SSO; outbox and event bus; SLA alerts and escalation for idle approvals; the rules table with an admin endpoint.

## 13. Stubs

| Stub | Why | Production version |
|---|---|---|
| `X-User-Id` header | The brief accepts a simple check | OIDC tokens from Ridgeline SSO |
| Quote editing (`501`) | The brief allows it | Reprice, reroute, void approvals, audit |
| Reporting DB as CSV loaded into Postgres | Only the export is available | Read replica with a `SELECT`-only role |
| Sending | Outside the brief | Outbox + event bus (section 11) |
| Trust auth on local Postgres | No secrets on screen | Managed Postgres, credentials from a secrets manager |
