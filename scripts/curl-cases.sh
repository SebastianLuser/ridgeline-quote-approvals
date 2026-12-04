#!/usr/bin/env bash
# Runs the curl test cases from docs/testing/curl-test-cases.md and prints PASS or FAIL for each.
# Needs a clean database (npm run db:setup), the mock stock API and the service running. Run from the repo root.
# Usage: bash scripts/curl-cases.sh        (BASE=http://127.0.0.1:3000 by default)

BASE="${BASE:-http://127.0.0.1:3000}"
PAYLOADS="docs/testing/payloads"
OUT="$(mktemp)"
SAMPLES="$(mktemp -d)"
ROWS="$(mktemp)"
CSV="${CSV_OUT:-docs/testing/test-cases.csv}"
trap 'rm -rf "$OUT" "$SAMPLES" "$ROWS"' EXIT

PASS=0
FAIL=0
STATUS=""
REQ_METHOD=""; REQ_PATH=""; REQ_USER=""; REQ_BODY_FILE=""; REQ_BODY=""
BODY_LABEL=""

req() { # method path user [payload-file]
  local args=(-s -o "$OUT" -w '%{http_code}' -X "$1" "$BASE$2")
  [ -n "$3" ] && args+=(-H "X-User-Id: $3")
  [ -n "$4" ] && args+=(-H "Content-Type: application/json" --data "@$4")
  REQ_METHOD="$1"; REQ_PATH="$2"; REQ_USER="$3"; REQ_BODY_FILE="${BODY_LABEL:-$4}"
  REQ_BODY=""; [ -n "$4" ] && REQ_BODY="$(tr -s ' \n\r\t' ' ' < "$4")"
  STATUS="$(curl "${args[@]}")"
}

csv_row() { # fields...
  local out="" f
  for f in "$@"; do out+="\"${f//\"/\"\"}\","; done
  echo "${out%,}"
}

jx() { # javascript expression over the last response body, as j
  node -e 'const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const v = new Function("j", "return " + process.argv[2])(j);
console.log(v === undefined || v === null ? "" : typeof v === "object" ? JSON.stringify(v) : v);' "$OUT" "$1"
}

check() { # name expected actual
  local result=FAIL
  if [ "$2" = "$3" ]; then
    PASS=$((PASS + 1)); result=PASS; echo "PASS  $1"
  else
    FAIL=$((FAIL + 1)); echo "FAIL  $1  (expected: $2, got: $3)"
  fi
  csv_row "$1" "$REQ_METHOD" "$REQ_PATH" "$REQ_USER" "$REQ_BODY_FILE" "$REQ_BODY" "$2" "$3" "$result" >> "$ROWS"
}

section() { echo; echo "== $1"; }

section "A. Health and authentication"
req GET /health
check "A1 health answers 200" 200 "$STATUS"
check "A1 health status ok" ok "$(jx j.status)"
req GET /quotes
check "A2 no X-User-Id header is 401" 401 "$STATUS"
req GET /quotes HACKER
check "A3 unknown user is 401" 401 "$STATUS"
req GET /quotes S01
check "A4 database is clean before the run" 0 "$(jx j.length)"
if [ "$(jx j.length)" != "0" ]; then
  echo "Database is not clean. Run: npm run db:setup  and start the service again."; exit 2
fi
req POST /drafts U01 "$PAYLOADS/t01-boundary-15.json"
check "A5 a manager cannot submit drafts (403)" 403 "$STATUS"

section "B. The 10 sample drafts from the data pack"
node -e '
const fs = require("fs");
const { drafts } = JSON.parse(fs.readFileSync("data-pack/draft_quotes.json", "utf8"));
for (const d of drafts) fs.writeFileSync(`${process.argv[1]}/${d.draft_id}.json`, JSON.stringify(d));
' "$SAMPLES"

sample() { # id routing-status approver flag-count
  BODY_LABEL="data-pack/draft_quotes.json#$1" req POST /drafts S01 "$SAMPLES/$1.json"
  check "B $1 created (201)" 201 "$STATUS"
  check "B $1 routing status" "$2" "$(jx j.status)"
  check "B $1 approver" "$3" "$(jx j.approver_id)"
  check "B $1 flag count" "$4" "$(jx 'j.specialist_review_flags.length')"
}
sample DQ-24101 specialist_only "" 0
sample DQ-24102 approver_required U01 0
sample DQ-24103 approver_required U05 1
sample DQ-24104 approver_required U05 1
sample DQ-24105 specialist_only "" 1
sample DQ-24106 approver_required U04 0
sample DQ-24107 approver_required U01 1
sample DQ-24108 specialist_only "" 1
sample DQ-24109 approver_required U04 2
sample DQ-24110 duplicate "" 0
check "B DQ-24110 is a duplicate of DQ-24102" DQ-24102 "$(jx j.duplicate_of)"

BODY_LABEL="data-pack/draft_quotes.json#DQ-24102" req POST /drafts S01 "$SAMPLES/DQ-24102.json"
check "B2 resubmitting a draft is idempotent (200)" 200 "$STATUS"

section "C. Tier boundaries and flags (custom payloads)"
custom() { # file routing-status approver net discount
  req POST /drafts S01 "$PAYLOADS/$1"
  check "C $1 routing status" "$2" "$(jx j.status)"
  check "C $1 approver" "$3" "$(jx j.approver_id)"
  [ -n "$4" ] && check "C $1 net total" "$4" "$(jx j.net_total)"
  [ -n "$5" ] && check "C $1 effective discount" "$5" "$(jx j.effective_discount_pct)"
}
custom t01-boundary-15.json specialist_only "" 790.5 15
custom t02-over-15.json approver_required U01 785.85 15.5
custom t03-exactly-25.json approver_required U01 697.5 25
custom t04-over-25.json approver_required U05 692.85 25.5
custom t05-under-25k.json specialist_only "" 23421.3 5
custom t06-big-order.json approver_required U01 27882.5 5
req POST /drafts S01 "$PAYLOADS/t07-confidence-and-unknown-part.json"
check "C t07 confidence 0.84 and an unknown part give 3 flags" 3 "$(jx 'j.specialist_review_flags.length')"
req POST /drafts S01 "$PAYLOADS/t08-duplicate-of-t01.json"
check "C t08 same RFQ and lines is a duplicate of DQ-T01" DQ-T01 "$(jx j.duplicate_of)"
req POST /drafts S01 "$PAYLOADS/t09-invalid.json"
check "C t09 an invalid draft is 422" 422 "$STATUS"

section "D. Review: roles, two-step approval and backups"
req GET "/quotes?status=pending_specialist&mine=true" S01
check "D1 S01 sees quotes waiting on them" true "$(jx 'j.length > 0')"
req GET /quotes/DQ-24102 U03
check "D2 any known user can read a quote" 200 "$STATUS"
check "D2 the raw draft is not exposed" false "$(jx '"raw_draft" in j')"

req POST /quotes/DQ-24102/approve U01
check "D3 the manager cannot approve before the specialist (403)" 403 "$STATUS"
req POST /quotes/DQ-24102/approve S01
check "D4 another specialist cannot approve a quote prepared by S02 (403)" 403 "$STATUS"
req POST /quotes/DQ-24102/approve S02 "$PAYLOADS/approve-comment.json"
check "D5 the preparer approves the specialist step (200)" 200 "$STATUS"
check "D5 status is pending_approver" pending_approver "$(jx j.status)"
req POST /quotes/DQ-24102/approve U03
check "D6 a manager from another region cannot approve (403)" 403 "$STATUS"
req POST /quotes/DQ-24102/approve U01
check "D7 the routed manager approves (200)" 200 "$STATUS"
check "D7 status is approved" approved "$(jx j.status)"
check "D7 approved snapshot is frozen" true "$(jx 'j.approved_snapshot !== null')"
req POST /quotes/DQ-24102/approve U01
check "D8 approving again is 409" 409 "$STATUS"

req POST /quotes/DQ-24102/mark-sent S02
check "D9 mark-sent without a channel is 422" 422 "$STATUS"
req POST /quotes/DQ-24102/mark-sent S02 "$PAYLOADS/mark-sent.json"
check "D10 the specialist marks the approved quote as sent" sent "$(jx j.status)"
req POST /quotes/DQ-24101/mark-sent S01 "$PAYLOADS/mark-sent.json"
check "D11 a quote that is not approved cannot be marked sent (409)" 409 "$STATUS"

req POST /quotes/DQ-24106/approve S03
req POST /quotes/DQ-24106/approve U02
check "D12 U02 is out of office, so U02 cannot approve DQ-24106 (403)" 403 "$STATUS"
req POST /quotes/DQ-24106/approve U04
check "D13 the backup director U04 approves instead" approved "$(jx j.status)"

req POST /quotes/DQ-24104/approve S03
req POST /quotes/DQ-24104/approve U01
check "D14 a regional manager cannot approve a VP quote (403)" 403 "$STATUS"
req POST /quotes/DQ-24104/approve U05
check "D15 the VP approves a discount over 25%" approved "$(jx j.status)"

req POST /quotes/DQ-24101/approve S02
check "D16 a specialist_only quote needs its own specialist (403)" 403 "$STATUS"
req POST /quotes/DQ-24101/approve S01
check "D17 a specialist_only quote is approved after one step" approved "$(jx j.status)"

req POST /quotes/DQ-24108/reject S02
check "D18 rejecting without a reason is 422" 422 "$STATUS"
req POST /quotes/DQ-24108/reject S02 "$PAYLOADS/reject-reason.json"
check "D19 rejecting with a reason" rejected "$(jx j.status)"
req POST /quotes/DQ-24108/approve S02
check "D20 a rejected quote cannot be approved (409)" 409 "$STATUS"

section "E. Concurrency and audit"
RACE="$( { curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'X-User-Id: S02' "$BASE/quotes/DQ-24105/approve" &
          curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'X-User-Id: S02' "$BASE/quotes/DQ-24105/approve" &
          wait; } | tr -d '\r' | sort | tr '\n' ' ')"
REQ_METHOD=POST; REQ_PATH=/quotes/DQ-24105/approve; REQ_USER="S02 (x2 at once)"; REQ_BODY_FILE=""; REQ_BODY=""
check "E1 two simultaneous approvals give one 200 and one 409" "200 409 " "$RACE"
req GET /quotes/DQ-24105 S01
check "E1 only one approval is stored" 1 "$(jx 'j.approvals.length')"

req GET /quotes/DQ-24102/audit S01
check "E2 audit trail of DQ-24102" \
  "draft_received,quote_routed,access_denied,access_denied,approved_specialist,access_denied,approved_approver,marked_sent" \
  "$(jx 'j.map(e => e.action).join(",")')"
check "E2 audit records who approved" "S02,U01" "$(jx 'j.filter(e => e.action.startsWith("approved")).map(e => e.actor_id).join(",")')"
check "E2 audit records status before and after" "pending_specialist>pending_approver" \
  "$(jx 'j.filter(e => e.action === "approved_specialist").map(e => e.status_before + ">" + e.status_after).join(",")')"

req PATCH /quotes/DQ-24103 S01
check "E3 editing a quote is a documented stub (501)" 501 "$STATUS"
req GET /quotes/NOPE S01
check "E4 an unknown quote is 404" 404 "$STATUS"
req GET /nowhere S01
check "E5 an unknown route is 404" 404 "$STATUS"

{ csv_row case method path user body_file body expected actual result; cat "$ROWS"; } > "$CSV"
echo
echo "CSV: $CSV"
echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
