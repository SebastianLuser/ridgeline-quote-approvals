import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRules } from "../../src/config.ts";
import { routeQuote } from "../../src/domain/routing.ts";
import type { ApprovalRules } from "../../src/domain/rules.ts";
import { outOfOffice, sampleApprovers } from "../fixtures/approvers.ts";
import { rulesWith } from "../fixtures/rules.ts";

const TODAY = "2026-10-12";
const rules = (): ApprovalRules => parseRules(rulesWith());

const route = (
  discount: number | null,
  netTotal: number,
  region: string | null = "West",
  overrides: Partial<{ rules: ApprovalRules; today: string }> = {},
) =>
  routeQuote({
    effectiveDiscountPct: discount,
    netTotal,
    customerRegion: region,
    rules: overrides.rules ?? rules(),
    approvers: sampleApprovers(),
    today: overrides.today ?? TODAY,
  });

test("should need only the specialist when the discount is 8% and the net total is under $25,000", () => {
  // Arrange and Act
  const decision = route(8, 12000);

  // Assert
  assert.equal(decision.routing_status, "specialist_only");
  assert.equal(decision.approver_id, null);
  assert.equal(decision.tier, null);
});

test("should route to the regional manager of the customer's region when the discount is 20%", () => {
  // Arrange and Act
  const decision = route(20, 5000, "West");

  // Assert
  assert.equal(decision.routing_status, "approver_required");
  assert.equal(decision.tier, "regional_manager");
  assert.equal(decision.approver_id, "U01");
});

test("should route to the regional manager when the net total is $30,000 even with a 5% discount", () => {
  // Arrange and Act
  const decision = route(5, 30000, "East");

  // Assert
  assert.equal(decision.tier, "regional_manager");
  assert.equal(decision.approver_id, "U03");
});

test("should route to the VP when the discount is 30%", () => {
  // Arrange and Act
  const decision = route(30, 8000, "West");

  // Assert
  assert.equal(decision.tier, "vp");
  assert.equal(decision.approver_id, "U05");
});

test("should route to the VP when the discount is over 25% even if the net total is also over $25,000", () => {
  // Arrange and Act
  const decision = route(26, 90000, "Central");

  // Assert
  assert.equal(decision.tier, "vp");
});

test("should keep exactly 15.00% with the specialist and send 15.01% to the manager", () => {
  // Arrange and Act
  const at = route(15, 1000);
  const over = route(15.01, 1000);

  // Assert
  assert.equal(at.routing_status, "specialist_only");
  assert.equal(over.tier, "regional_manager");
});

test("should keep exactly 25.00% with the manager and send 25.01% to the VP", () => {
  // Arrange and Act
  const at = route(25, 1000);
  const over = route(25.01, 1000);

  // Assert
  assert.equal(at.tier, "regional_manager");
  assert.equal(over.tier, "vp");
});

test("should treat $25,000.00 as manager territory and $24,999.99 as specialist only", () => {
  // Arrange and Act
  const at = route(0, 25000);
  const under = route(0, 24999.99);

  // Assert
  assert.equal(at.tier, "regional_manager");
  assert.equal(under.routing_status, "specialist_only");
});

test("should route to the backup U04 when the Central manager U02 is out of office", () => {
  // Arrange and Act
  const decision = route(20, 5000, "Central");

  // Assert
  assert.equal(decision.approver_id, "U04");
  assert.equal(decision.original_approver_id, "U02");
});

test("should route back to U02 when the out-of-office range has ended", () => {
  // Arrange and Act
  const decision = route(20, 5000, "Central", { today: "2026-10-17" });

  // Assert
  assert.equal(decision.approver_id, "U02");
  assert.equal(decision.original_approver_id, "U02");
});

test("should follow the chain to the VP when the backup director is also out of office", () => {
  // Arrange
  const approvers = sampleApprovers();
  approvers.set("U04", outOfOffice(approvers, "U04"));

  // Act
  const decision = routeQuote({
    effectiveDiscountPct: 20,
    netTotal: 5000,
    customerRegion: "Central",
    rules: rules(),
    approvers,
    today: TODAY,
  });

  // Assert
  assert.equal(decision.approver_id, "U05");
});

test("should leave the approver unassigned and flag it when no backup is available", () => {
  // Arrange
  const approvers = sampleApprovers();
  approvers.set("U04", outOfOffice(approvers, "U04"));
  approvers.set("U05", outOfOffice(approvers, "U05"));

  // Act
  const decision = routeQuote({
    effectiveDiscountPct: 20,
    netTotal: 5000,
    customerRegion: "Central",
    rules: rules(),
    approvers,
    today: TODAY,
  });

  // Assert
  assert.equal(decision.routing_status, "approver_required");
  assert.equal(decision.approver_id, null);
  assert.match(decision.flags[0]?.reason ?? "", /no available backup for U02/);
});

test("should flag the quote when no manager exists for the customer's region", () => {
  // Arrange and Act
  const decision = route(20, 5000, "Atlantis");

  // Assert
  assert.equal(decision.approver_id, null);
  assert.deepEqual(decision.flags, [
    { line: null, reason: "no regional_manager found for region Atlantis" },
  ]);
});

test("should change the routing when the threshold in the rules changes", () => {
  // Arrange
  const strict = parseRules(
    rulesWith({
      approval_tiers: rulesWith().approval_tiers.map((t) =>
        t.tier === "regional_manager" ? { ...t, discount_pct_over: 5 } : t,
      ),
    }),
  );

  // Act
  const withDefault = route(8, 1000);
  const withStrict = route(8, 1000, "West", { rules: strict });

  // Assert
  assert.equal(withDefault.routing_status, "specialist_only");
  assert.equal(withStrict.tier, "regional_manager");
});

test("should pick the first matching tier in order when several tiers match", () => {
  // Arrange
  const reversed = parseRules(
    rulesWith({ approval_tiers: [...rulesWith().approval_tiers].reverse() }),
  );

  // Act
  const decision = route(30, 1000, "West", { rules: reversed });

  // Assert
  assert.equal(decision.tier, "regional_manager");
});

test("should rely only on the net total when nothing could be priced", () => {
  // Arrange and Act
  const decision = route(null, 0);

  // Assert
  assert.equal(decision.routing_status, "specialist_only");
});
