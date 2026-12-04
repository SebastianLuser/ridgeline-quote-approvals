import assert from "node:assert/strict";
import { test } from "node:test";
import { priceLines } from "../../src/domain/pricing.ts";
import { catalog, contract, line } from "../fixtures/quotes.ts";

const TODAY = "2026-10-12";

test("should use the list price and report the discount when the customer has no contract", () => {
  // Arrange
  const input = {
    lines: [line(1, "A", 10)],
    proposedDiscountPct: 8,
    products: catalog(["A", 100]),
    customerContracts: [],
    today: TODAY,
  };

  // Act
  const result = priceLines(input);

  // Assert
  assert.equal(result.lines[0]?.price_source, "list");
  assert.equal(result.list_total, 1000);
  assert.equal(result.net_total, 920);
  assert.equal(result.effective_discount_pct, 8);
  assert.deepEqual(result.flags, []);
});

test("should use the contract price and raise the effective discount when a contract is valid today", () => {
  // Arrange
  const input = {
    lines: [line(1, "A", 10)],
    proposedDiscountPct: 10,
    products: catalog(["A", 100]),
    customerContracts: [contract("A", 80, "2026-01-01", "2026-12-31")],
    today: TODAY,
  };

  // Act
  const result = priceLines(input);

  // Assert
  assert.equal(result.lines[0]?.price_source, "contract");
  assert.equal(result.lines[0]?.unit_price, 80);
  assert.equal(result.net_total, 720);
  assert.equal(result.effective_discount_pct, 28);
});

test("should accept a contract on its first and last valid day when checking validity", () => {
  // Arrange
  const products = catalog(["A", 100]);
  const lines = [line(1, "A", 1)];
  const onFirstDay = contract("A", 80, TODAY, "2026-12-31");
  const onLastDay = contract("A", 80, "2026-01-01", TODAY);

  // Act
  const first = priceLines({
    lines,
    proposedDiscountPct: 0,
    products,
    customerContracts: [onFirstDay],
    today: TODAY,
  });
  const last = priceLines({
    lines,
    proposedDiscountPct: 0,
    products,
    customerContracts: [onLastDay],
    today: TODAY,
  });

  // Assert
  assert.equal(first.lines[0]?.price_source, "contract");
  assert.equal(last.lines[0]?.price_source, "contract");
});

test("should fall back to the list price and flag the line when the contract has expired", () => {
  // Arrange
  const input = {
    lines: [line(1, "A", 2)],
    proposedDiscountPct: 12,
    products: catalog(["A", 50]),
    customerContracts: [contract("A", 40, "2025-01-01", "2025-12-31")],
    today: TODAY,
  };

  // Act
  const result = priceLines(input);

  // Assert
  assert.equal(result.lines[0]?.price_source, "list");
  assert.equal(result.net_total, 88);
  assert.deepEqual(result.flags, [
    { line: 1, reason: "contract price expired on 2025-12-31, list price used" },
  ]);
});

test("should fall back to the list price and flag the line when the contract has not started", () => {
  // Arrange
  const input = {
    lines: [line(1, "A", 1)],
    proposedDiscountPct: 0,
    products: catalog(["A", 50]),
    customerContracts: [contract("A", 40, "2027-01-01", "2027-12-31")],
    today: TODAY,
  };

  // Act
  const result = priceLines(input);

  // Assert
  assert.equal(result.lines[0]?.price_source, "list");
  assert.deepEqual(result.flags, [
    { line: 1, reason: "contract price starts on 2027-01-01, list price used" },
  ]);
});

test("should prefer the valid contract when an expired one also exists for the same part", () => {
  // Arrange
  const input = {
    lines: [line(1, "A", 1)],
    proposedDiscountPct: 0,
    products: catalog(["A", 50]),
    customerContracts: [
      contract("A", 45, "2025-01-01", "2025-12-31"),
      contract("A", 40, "2026-01-01", "2026-12-31"),
    ],
    today: TODAY,
  };

  // Act
  const result = priceLines(input);

  // Assert
  assert.equal(result.lines[0]?.unit_price, 40);
  assert.deepEqual(result.flags, []);
});

test("should ignore contracts for other parts when pricing a line", () => {
  // Arrange
  const input = {
    lines: [line(1, "A", 1)],
    proposedDiscountPct: 0,
    products: catalog(["A", 50], ["B", 10]),
    customerContracts: [contract("B", 5, "2026-01-01", "2026-12-31")],
    today: TODAY,
  };

  // Act
  const result = priceLines(input);

  // Assert
  assert.equal(result.lines[0]?.price_source, "list");
  assert.equal(result.net_total, 50);
});

test("should flag the line and leave it out of the totals when the part is unknown to reporting", () => {
  // Arrange
  const input = {
    lines: [line(1, "A", 1), line(2, "GHOST", 5)],
    proposedDiscountPct: 10,
    products: catalog(["A", 100]),
    customerContracts: [],
    today: TODAY,
  };

  // Act
  const result = priceLines(input);

  // Assert
  assert.equal(result.lines[1]?.price_source, null);
  assert.equal(result.lines[1]?.unit_price, null);
  assert.equal(result.list_total, 100);
  assert.equal(result.net_total, 90);
  assert.deepEqual(result.flags, [
    { line: 2, reason: "part not found in reporting database, excluded from totals" },
  ]);
});

test("should return no effective discount when no line could be priced", () => {
  // Arrange
  const input = {
    lines: [line(1, "GHOST", 5)],
    proposedDiscountPct: 10,
    products: catalog(),
    customerContracts: [],
    today: TODAY,
  };

  // Act
  const result = priceLines(input);

  // Assert
  assert.equal(result.net_total, 0);
  assert.equal(result.effective_discount_pct, null);
});

test("should round only the totals when line amounts carry fractions of a cent", () => {
  // Arrange
  const input = {
    lines: [line(1, "A", 3), line(2, "B", 3)],
    proposedDiscountPct: 5,
    products: catalog(["A", 3.33], ["B", 3.33]),
    customerContracts: [],
    today: TODAY,
  };

  // Act
  const result = priceLines(input);

  // Assert
  assert.equal(result.list_total, 19.98);
  assert.equal(result.net_total, 18.98);
  assert.equal(result.effective_discount_pct, 5);
});
