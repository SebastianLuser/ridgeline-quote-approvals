import assert from "node:assert/strict";
import { test } from "node:test";
import { roundMoney } from "../../src/domain/money.ts";
import { businessDate, hoursBetween } from "../../src/domain/time.ts";

test("should round half up to two decimals when the binary float sits just below the tie", () => {
  // Arrange
  const value = 1.005;

  // Act
  const rounded = roundMoney(value);

  // Assert
  assert.equal(rounded, 1.01);
});

test("should keep values that already have two decimals when rounding", () => {
  // Arrange, Act and Assert
  assert.equal(roundMoney(1234.56), 1234.56);
  assert.equal(roundMoney(0), 0);
  assert.equal(roundMoney(17.499999), 17.5);
});

test("should return the Chicago calendar date when the instant is late evening there but next day in UTC", () => {
  // Arrange
  const instant = new Date("2026-10-12T03:30:00Z");

  // Act
  const date = businessDate(instant);

  // Assert
  assert.equal(date, "2026-10-11");
});

test("should return the same calendar date when the instant is mid-morning in Chicago", () => {
  // Arrange
  const instant = new Date("2026-10-12T09:30:00-05:00");

  // Act
  const date = businessDate(instant);

  // Assert
  assert.equal(date, "2026-10-12");
});

test("should return fractional hours when the instants are not a whole number of hours apart", () => {
  // Arrange
  const exportedAt = new Date("2026-10-11T02:00:00-05:00");
  const now = new Date("2026-10-12T09:30:00-05:00");

  // Act
  const hours = hoursBetween(exportedAt, now);

  // Assert
  assert.equal(hours, 31.5);
});
