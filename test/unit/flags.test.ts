import assert from "node:assert/strict";
import { test } from "node:test";
import { confidenceFlags, reportingFreshnessFlags, stockFlags } from "../../src/domain/flags.ts";
import type { StockReading, StockResult } from "../../src/domain/types.ts";
import { line } from "../fixtures/quotes.ts";

const NOW = new Date("2026-10-12T09:30:00-05:00");

const reading = (part: string, asOf: string, units: number[]): StockReading => ({
  part_number: part,
  as_of: asOf,
  warehouses: { DAL: units[0] ?? 0, PHX: units[1] ?? 0, ATL: units[2] ?? 0 },
});

const stockOk = (readings: StockReading[], notFound: string[] = []): StockResult => ({
  status: "ok",
  readings: new Map(readings.map((r) => [r.part_number, r])),
  not_found: new Set(notFound),
});

test("should flag only the lines below the confidence threshold when checking extraction", () => {
  // Arrange
  const lines = [line(1, "A", 1, 0.97), line(2, "B", 1, 0.62), line(3, "C", 1, 0.79)];

  // Act
  const flags = confidenceFlags(lines, 0.85);

  // Assert
  assert.deepEqual(flags, [
    { line: 2, reason: "extraction confidence 0.62" },
    { line: 3, reason: "extraction confidence 0.79" },
  ]);
});

test("should not flag lines at or above the threshold when confidence is 0.85, 0.88 or 0.91", () => {
  // Arrange
  const lines = [line(1, "A", 1, 0.85), line(2, "B", 1, 0.88), line(3, "C", 1, 0.91)];

  // Act
  const flags = confidenceFlags(lines, 0.85);

  // Assert
  assert.deepEqual(flags, []);
});

test("should flag the part when it has no stock in any warehouse", () => {
  // Arrange
  const stock = stockOk([reading("A", "2026-10-12T08:00:00-05:00", [0, 0, 0])]);

  // Act
  const flags = stockFlags([line(1, "A", 1)], stock, NOW, 24);

  // Assert
  assert.deepEqual(flags, [{ line: 1, reason: "out of stock in all warehouses" }]);
});

test("should not flag the part when at least one warehouse has stock", () => {
  // Arrange
  const stock = stockOk([reading("A", "2026-10-12T08:00:00-05:00", [0, 5, 0])]);

  // Act
  const flags = stockFlags([line(1, "A", 1)], stock, NOW, 24);

  // Assert
  assert.deepEqual(flags, []);
});

test("should flag the part when the stock API does not know it", () => {
  // Arrange
  const stock = stockOk([], ["RL120374"]);

  // Act
  const flags = stockFlags([line(3, "RL120374", 25)], stock, NOW, 24);

  // Assert
  assert.deepEqual(flags, [{ line: 3, reason: "part not found in stock API" }]);
});

test("should flag the reading when it is older than the maximum age", () => {
  // Arrange
  const stock = stockOk([reading("A", "2026-10-10T08:00:00-05:00", [10, 10, 10])]);

  // Act
  const flags = stockFlags([line(1, "A", 1)], stock, NOW, 24);

  // Assert
  assert.equal(flags.length, 1);
  assert.equal(flags[0]?.line, 1);
  assert.match(flags[0]?.reason ?? "", /^stale stock reading \(49\.5 h old/);
});

test("should not flag the reading when its age is exactly the maximum", () => {
  // Arrange
  const stock = stockOk([reading("A", "2026-10-11T09:30:00-05:00", [10, 10, 10])]);

  // Act
  const flags = stockFlags([line(1, "A", 1)], stock, NOW, 24);

  // Assert
  assert.deepEqual(flags, []);
});

test("should raise one quote-level flag and no line flags when stock is unavailable", () => {
  // Arrange
  const stock: StockResult = { status: "unavailable", attempts: 4, error: "HTTP 503" };

  // Act
  const flags = stockFlags([line(1, "A", 1), line(2, "B", 1)], stock, NOW, 24);

  // Assert
  assert.deepEqual(flags, [{ line: null, reason: "stock unavailable after retries" }]);
});

test("should flag an out-of-stock and stale reading separately when both apply", () => {
  // Arrange
  const stock = stockOk([reading("A", "2026-10-10T08:00:00-05:00", [0, 0, 0])]);

  // Act
  const flags = stockFlags([line(1, "A", 1)], stock, NOW, 24);

  // Assert
  assert.equal(flags.length, 2);
});

test("should not flag the reporting export when it is 31.5 hours old and the limit is 36", () => {
  // Arrange
  const exportedAt = new Date("2026-10-11T02:00:00-05:00");

  // Act
  const flags = reportingFreshnessFlags(exportedAt, NOW, 36);

  // Assert
  assert.deepEqual(flags, []);
});

test("should flag the reporting export when it is older than the limit", () => {
  // Arrange
  const exportedAt = new Date("2026-10-10T20:00:00-05:00");

  // Act
  const flags = reportingFreshnessFlags(exportedAt, NOW, 36);

  // Assert
  assert.deepEqual(flags, [{ line: null, reason: "reporting export is 37.5 h old" }]);
});
