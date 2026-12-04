# Manual test cases with curl

Run the service locally and check each behavior from the console. Everything uses fixed time `2026-10-12 09:30 Central` (the policy's processing date), so results are reproducible.

## 1. Setup (three terminals, repo root)

**Terminal 1: database** (once)

```powershell
docker compose up -d --wait
```

**Terminal 2: mock stock API** (default 10% of calls return 503, which shows the retries)

```powershell
$env:PORT = 8090; python data-pack/mock_stock_api.py
```

**Terminal 3: service** (Git Bash: `source scripts/dev-env.sh`)

```powershell
. .\scripts\dev-env.ps1
npm run db:setup
npm start
```

`npm run db:setup` drops and recreates both schemas, so it also resets the quotes. Run it before every full pass.

### Shortcut: run every case automatically

In a fourth terminal, with Git Bash (it needs `bash`, `curl` and `node`):

```bash
bash scripts/curl-cases.sh
```

It prints `PASS` or `FAIL` for each case below and exits with a non-zero code if any fail. Expected: `Result: 107 passed, 0 failed`.

It also writes every check to [`test-cases.csv`](test-cases.csv) (set `CSV_OUT` to change the path) with the columns `case`, `method`, `path`, `user`, `body_file`, `body`, `expected`, `actual` and `result`.

### Conventions used below

- `X-User-Id` is the identity stub. Specialists: `S01`, `S02`, `S03`. Managers: `U01` West, `U02` Central (out of office 12-16 Oct), `U03` East. `U04` is the director and backup of the managers. `U05` is the VP.
- Examples use bash. In PowerShell call `curl.exe` (plain `curl` is an alias of another command) and keep the `-d "@file"` form, which avoids JSON quoting problems.
- `BASE=http://127.0.0.1:3000`

## 2. Health and authentication

| # | Command | Expected |
|---|---|---|
| A1 | `curl -s $BASE/health` | `200`, `"status":"ok"`, `reporting_export.age_hours` is `31.5` |
| A2 | `curl -s -w ' [%{http_code}]' $BASE/quotes` | `401` `X-User-Id header is required` |
| A3 | `curl -s -w ' [%{http_code}]' -H 'X-User-Id: HACKER' $BASE/quotes` | `401` `unknown user HACKER` |
| A5 | `curl -s -w ' [%{http_code}]' -X POST -H 'X-User-Id: U01' -H 'Content-Type: application/json' -d @docs/testing/payloads/t01-boundary-15.json $BASE/drafts` | `403` only a specialist can submit drafts |

## 3. The 10 sample drafts

Submit one draft as a specialist. `-d @file` sends a file as the body:

```bash
curl -s -X POST -H 'X-User-Id: S01' -H 'Content-Type: application/json' \
  -d @drafts/DQ-24103.json $BASE/drafts
```

(Extract each draft from `data-pack/draft_quotes.json`; the script does it for you.) Example response:

```json
{"draft_id":"DQ-24103","status":"approver_required","net_total":728.8,"effective_discount_pct":26.22,
 "approver_id":"U05","specialist_review_flags":[{"line":3,"reason":"part not found in stock API"}],
 "duplicate_of":null,"quote_status":"pending_specialist"}
```

| Draft | `status` | `approver_id` | Flags | What it shows |
|---|---|---|---|---|
| DQ-24101 | `specialist_only` | `null` | 0 | 8% discount, small total |
| DQ-24102 | `approver_required` | `U01` | 0 | 18% and a West customer: regional manager |
| DQ-24103 | `approver_required` | `U05` | 1 | 22% proposed, but **26.22% effective** because of contract prices: VP. Part `RL120374` is unknown to the stock API |
| DQ-24104 | `approver_required` | `U05` | 1 | 30% discount: VP. Stock reading from 10 Oct is stale (49.5 h) |
| DQ-24105 | `specialist_only` | `null` | 1 | Line 3 extraction confidence 0.62 |
| DQ-24106 | `approver_required` | `U04` | 0 | Net total $47,652 over $25,000: Central manager `U02` is out, so the **backup `U04`** |
| DQ-24107 | `approver_required` | `U01` | 1 | 12% proposed, **15.38% effective**; line 1 contract expired 2025-12-31, list price used |
| DQ-24108 | `specialist_only` | `null` | 1 | `RL110322` has no stock in the 3 warehouses |
| DQ-24109 | `approver_required` | `U04` | 2 | Confidence 0.79 on line 3, stale stock on line 6, backup for `U02` |
| DQ-24110 | `duplicate` | `null` | 0 | Same RFQ and lines as DQ-24102: `duplicate_of: DQ-24102`, no approval request |

Submitting the same `draft_id` again returns `200` with the stored result and changes nothing.

`npm run process` does the same for all 10 drafts through the database and writes `outputs/routing_results.json`.

## 4. Tier boundaries (custom payloads)

Customer `C1002` (West, no contracts), part `RL104165` list price $9.30, quantity 100 gives a list total of $930.00. Submit each file with the command from section 3 (`-d @docs/testing/payloads/<file>`).

| File | Proposed | Expected `status` / `approver_id` | `net_total` | Why |
|---|---|---|---|---|
| `t01-boundary-15.json` | 15% | `specialist_only` / `null` | 790.50 | 15.00% is not over 15% |
| `t02-over-15.json` | 15.5% | `approver_required` / `U01` | 785.85 | Just over 15%: West manager |
| `t03-exactly-25.json` | 25% | `approver_required` / `U01` | 697.50 | 25.00% is not over 25% |
| `t04-over-25.json` | 25.5% | `approver_required` / `U05` | 692.85 | Over 25%: VP |
| `t05-under-25k.json` | 5% | `specialist_only` / `null` | 23421.30 | Net total just under $25,000 |
| `t06-big-order.json` | 5% | `approver_required` / `U01` | 27882.50 | Net total of $25,000 or more |
| `t07-confidence-and-unknown-part.json` | 5% | any | | **3 flags**: confidence 0.84 on line 2, unknown part on line 3 (reporting and stock API). Confidence 0.85 on line 1 is not flagged |
| `t08-duplicate-of-t01.json` | 15% | `duplicate` | | `duplicate_of: DQ-T01` (submit after t01) |
| `t09-invalid.json` | | `422` | | Lists every problem: `draft_id`, `proposed_discount_pct`, `lines` |

The rules behind these numbers are in `config/approval_rules.json`. Change a threshold there, restart the service, and the same payloads route differently.

## 5. Review and approval

Read:

```bash
curl -s -H 'X-User-Id: S02' "$BASE/quotes?status=pending_specialist&mine=true"   # my queue
curl -s -H 'X-User-Id: U03' $BASE/quotes/DQ-24102                               # detail with lines, flags, approvals
```

Two-step approval of DQ-24102 (prepared by `S02`, routed to `U01`):

| # | Command | Expected |
|---|---|---|
| D3 | approve as `U01` | `403`: the manager cannot go before the specialist. The attempt is written to the audit log |
| D4 | approve as `S01` | `403`: the quote belongs to `S02` |
| D5 | approve as `S02` with `-d @docs/testing/payloads/approve-comment.json` | `200`, `status: pending_approver` |
| D6 | approve as `U03` | `403`: wrong region |
| D7 | approve as `U01` | `200`, `status: approved`, `approved_snapshot` is filled |
| D8 | approve as `U01` again | `409` |
| D10 | `POST /quotes/DQ-24102/mark-sent` as `S02` with `-d @docs/testing/payloads/mark-sent.json` | `200`, `status: sent` |

The approve command is:

```bash
curl -s -X POST -H 'X-User-Id: S02' -H 'Content-Type: application/json' \
  -d @docs/testing/payloads/approve-comment.json $BASE/quotes/DQ-24102/approve
```

Other roles and flows:

| # | Quote | Command | Expected |
|---|---|---|---|
| D12 | DQ-24106 | `S03` approves, then `U02` approves | `U02` gets `403`: out of office and not the assigned approver |
| D13 | DQ-24106 | `U04` approves | `200`, `approved`: the backup acts |
| D14 | DQ-24104 | `S03` approves, then `U01` approves | `403`: a regional manager cannot approve a VP quote |
| D15 | DQ-24104 | `U05` approves | `200`, `approved` |
| D16 | DQ-24101 | `S02` approves | `403`: assigned to `S01` |
| D17 | DQ-24101 | `S01` approves | `200`, `approved` in one step (`specialist_only`) |
| D18 | DQ-24108 | `S02` rejects without a body | `422`: a reason is required |
| D19 | DQ-24108 | `S02` rejects with `-d @docs/testing/payloads/reject-reason.json` | `200`, `rejected` |
| D20 | DQ-24108 | `S02` approves | `409`: already decided |

## 6. Concurrency, audit and stubs

Two approvals of the same step at the same moment (DQ-24105, prepared by `S02`):

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'X-User-Id: S02' $BASE/quotes/DQ-24105/approve &
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'X-User-Id: S02' $BASE/quotes/DQ-24105/approve &
wait
```

Expected: one `200` and one `409`, and `GET /quotes/DQ-24105` shows exactly one approval.

Audit trail (who, what, when, status before and after):

```bash
curl -s -H 'X-User-Id: S01' $BASE/quotes/DQ-24102/audit
```

Expected actions for DQ-24102, in order: `draft_received`, `quote_routed`, `access_denied`, `access_denied`, `approved_specialist`, `access_denied`, `approved_approver`, `marked_sent`. Each entry has `actor_id`, `status_before`, `status_after`, `details` and `at`.

Stub: `curl -s -w ' [%{http_code}]' -X PATCH -H 'X-User-Id: S01' $BASE/quotes/DQ-24103` returns `501`. An edit would reprice, reroute and void prior approvals.

Unknown quote `GET /quotes/NOPE` and unknown route `GET /nowhere` both return `404`.

## 7. Reliability (manual)

These need the environment changed, so they are not in the script. The automated integration tests cover both (`npm run test:integration`).

**Stock API down.** In terminal 2 press `Ctrl+C` to stop the mock, then:

```bash
curl -s -w ' [%{http_code}]' -X POST -H 'X-User-Id: S01' -H 'Content-Type: application/json' \
  -d @docs/testing/payloads/f01-stock-down.json $BASE/drafts
```

Expected after about 1.5 seconds (4 attempts, backoff of 0.2, 0.4 and 0.8 s; if the API answers 503 instead of refusing the connection it waits the `retry_after_seconds` it asks for, about 7 s in total): `201`, the quote is routed, and `specialist_review_flags` is `[{"line":null,"reason":"stock unavailable after retries"}]`. It is not blocked and no stock is guessed. `GET /health` shows `"stock_api":"unavailable"`. Start the mock again afterwards.

**Reporting data older than 36 hours.** Stop the service, start it with a later clock, and submit:

```powershell
$env:NOW = "2026-10-14T09:30:00-05:00"; npm start
```

```bash
curl -s -X POST -H 'X-User-Id: S01' -H 'Content-Type: application/json' \
  -d @docs/testing/payloads/f02-stale-reporting.json $BASE/drafts
```

Expected: a quote-level flag `reporting export is 79.5 h old` (and `GET /health` shows `age_hours: 79.5`). Stock flags can appear too, because the readings are also older under the later clock. With the normal clock the export is 31.5 h old, under the 36 h limit, so nothing is flagged.

## 8. Clean up

Stop the service and the mock with `Ctrl+C`. To stop the database: `docker compose down` (the data volume stays; add `-v` to delete it).
