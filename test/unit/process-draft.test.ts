import assert from "node:assert/strict";
import { test } from "node:test";
import { InvalidError } from "../../src/app/errors.ts";
import { processDraft } from "../../src/app/process-draft.ts";
import { toRoutingResult } from "../../src/domain/quote.ts";
import { draftOf, fakeDeps } from "../fixtures/fakes.ts";

const priced = { products: [{ part_number: "A", list_price: 100 }] };
const stockFor = (units: number, asOf = "2026-10-12T08:00:00-05:00") => ({
  status: "ok" as const,
  readings: new Map([
    ["A", { part_number: "A", warehouses: { DAL: units, PHX: 0, ATL: 0 }, as_of: asOf }],
  ]),
  not_found: new Set<string>(),
});

test("should route to the specialist only and store pending_specialist when the discount is small", async () => {
  // Arrange
  const { deps, stored } = fakeDeps({ ...priced, stock: stockFor(50) });

  // Act
  const { record, created } = await processDraft(deps, draftOf());

  // Assert
  assert.equal(created, true);
  assert.equal(record.routing_status, "specialist_only");
  assert.equal(record.status, "pending_specialist");
  assert.equal(record.net_total, 920);
  assert.equal(record.effective_discount_pct, 8);
  assert.equal(record.approver_id, null);
  assert.equal(record.specialist_id, "S01");
  assert.equal(stored.length, 1);
});

test("should route to the backup manager and keep the original when the Central manager is out", async () => {
  // Arrange
  const { deps } = fakeDeps({ ...priced, stock: stockFor(50) });

  // Act
  const { record } = await processDraft(
    deps,
    draftOf({ customer_id: "C2", proposed_discount_pct: 20 }),
  );

  // Assert
  assert.equal(record.routing_status, "approver_required");
  assert.equal(record.approver_id, "U04");
  assert.equal(record.original_approver_id, "U02");
});

test("should collect pricing, confidence and stock flags sorted by line with quote-level flags last", async () => {
  // Arrange
  const lines = [
    {
      line: 1,
      part_number: "A",
      description: "",
      quantity: 1,
      unit: "EA",
      extraction_confidence: 0.62,
    },
    {
      line: 2,
      part_number: "GHOST",
      description: "",
      quantity: 1,
      unit: "EA",
      extraction_confidence: 0.97,
    },
  ];
  const { deps } = fakeDeps({ ...priced, stock: stockFor(0) });

  // Act
  const { record } = await processDraft(deps, draftOf({ lines }));

  // Assert
  assert.deepEqual(
    record.flags.map((f) => `${f.line}:${f.reason}`),
    [
      "1:extraction confidence 0.62",
      "1:out of stock in all warehouses",
      "2:part not found in reporting database, excluded from totals",
    ],
  );
});

test("should still route the quote and flag it when stock is unavailable after retries", async () => {
  // Arrange
  const stock = { status: "unavailable" as const, attempts: 4, error: "HTTP 503" };
  const { deps } = fakeDeps({ ...priced, stock });

  // Act
  const { record } = await processDraft(deps, draftOf());

  // Assert
  assert.equal(record.status, "pending_specialist");
  assert.deepEqual(record.flags, [{ line: null, reason: "stock unavailable after retries" }]);
  assert.equal(record.lines[0]?.stock, null);
});

test("should flag the whole quote when the reporting export is older than 36 hours", async () => {
  // Arrange
  const { deps } = fakeDeps({
    ...priced,
    stock: stockFor(50),
    exportedAt: "2026-10-10T20:00:00-05:00",
  });

  // Act
  const { record } = await processDraft(deps, draftOf());

  // Assert
  assert.deepEqual(record.flags, [{ line: null, reason: "reporting export is 37.5 h old" }]);
});

test("should flag the quote and leave the approver unassigned when the customer is unknown", async () => {
  // Arrange
  const { deps } = fakeDeps({ ...priced, stock: stockFor(50) });

  // Act
  const { record } = await processDraft(
    deps,
    draftOf({ customer_id: "NOPE", proposed_discount_pct: 20 }),
  );

  // Assert
  assert.equal(record.approver_id, null);
  assert.ok(record.flags.some((f) => f.reason === "customer not found in reporting database"));
  assert.ok(record.flags.some((f) => f.reason.startsWith("no regional_manager found")));
});

test("should store a duplicate without pricing, approver or stock lookup when the RFQ and lines repeat", async () => {
  // Arrange
  const { deps, stored, stockCalls } = fakeDeps({ ...priced, stock: stockFor(50) });
  await processDraft(deps, draftOf({ draft_id: "DQ-1", created_at: "2026-10-12T08:11:00-05:00" }));

  // Act
  const { record } = await processDraft(
    deps,
    draftOf({ draft_id: "DQ-2", created_at: "2026-10-12T09:25:00-05:00" }),
  );

  // Assert
  assert.equal(record.routing_status, "duplicate");
  assert.equal(record.status, "duplicate");
  assert.equal(record.duplicate_of, "DQ-1");
  assert.equal(record.approver_id, null);
  assert.equal(record.net_total, null);
  assert.equal(stockCalls.length, 1);
  assert.equal(stored.length, 2);
});

test("should return the stored quote without reprocessing when the same draft_id arrives twice", async () => {
  // Arrange
  const { deps, stored, audit, stockCalls } = fakeDeps({ ...priced, stock: stockFor(50) });
  await processDraft(deps, draftOf());

  // Act
  const second = await processDraft(deps, draftOf());

  // Assert
  assert.equal(second.created, false);
  assert.equal(stored.length, 1);
  assert.equal(audit.length, 2);
  assert.equal(stockCalls.length, 1);
});

test("should return the winning quote when a concurrent insert of the same draft_id loses the race", async () => {
  // Arrange
  const { deps, stored, quotes } = fakeDeps({ ...priced, stock: stockFor(50) });
  const first = await processDraft(deps, draftOf());
  stored.pop();
  const realFind = quotes.findByDraftId;
  let lookups = 0;
  quotes.findByDraftId = async (id) => {
    lookups += 1;
    if (lookups === 1) return null;
    stored.push(first.record);
    return realFind(id);
  };
  quotes.insertWithAudit = async () => false;

  // Act
  const result = await processDraft(deps, draftOf());

  // Assert
  assert.equal(result.created, false);
  assert.equal(result.record.draft_id, "DQ-1");
});

test("should write received and routed audit entries when a quote is processed", async () => {
  // Arrange
  const { deps, audit } = fakeDeps({ ...priced, stock: stockFor(50) });

  // Act
  await processDraft(deps, draftOf());

  // Assert
  assert.deepEqual(
    audit.map((e) => [e.action, e.actor_id, e.status_before, e.status_after]),
    [
      ["draft_received", "system", null, null],
      ["quote_routed", "system", null, "pending_specialist"],
    ],
  );
});

test("should write received and duplicate_detected audit entries when a draft is a duplicate", async () => {
  // Arrange
  const { deps, audit } = fakeDeps({ ...priced, stock: stockFor(50) });
  await processDraft(deps, draftOf({ created_at: "2026-10-12T08:11:00-05:00" }));

  // Act
  await processDraft(deps, draftOf({ draft_id: "DQ-2", created_at: "2026-10-12T09:25:00-05:00" }));

  // Assert
  assert.deepEqual(
    audit.slice(2).map((e) => e.action),
    ["draft_received", "duplicate_detected"],
  );
});

test("should reject the draft with every problem listed when the input is invalid", async () => {
  // Arrange
  const { deps, stored } = fakeDeps();

  // Act and Assert
  await assert.rejects(
    processDraft(deps, draftOf({ draft_id: "", proposed_discount_pct: 140, lines: [] })),
    (error: unknown) =>
      error instanceof InvalidError &&
      error.details.includes("draft_id is required") &&
      error.details.includes("proposed_discount_pct must be between 0 and 100") &&
      error.details.includes("lines must be a non-empty array"),
  );
  assert.equal(stored.length, 0);
});

test("should map a stored quote to the routing result shape when exporting", async () => {
  // Arrange
  const { deps } = fakeDeps({ ...priced, stock: stockFor(50) });
  const { record } = await processDraft(deps, draftOf());

  // Act
  const result = toRoutingResult(record);

  // Assert
  assert.deepEqual(result, {
    draft_id: "DQ-1",
    status: "specialist_only",
    net_total: 920,
    effective_discount_pct: 8,
    approver_id: null,
    specialist_review_flags: [],
    duplicate_of: null,
  });
});
