import assert from "node:assert/strict";
import { test } from "node:test";
import { findDuplicateOf, linesFingerprint } from "../../src/domain/duplicates.ts";
import { line } from "../fixtures/quotes.ts";

const at = (iso: string) => new Date(iso);

const original = (draftId: string, iso: string, rfq = "RFQ-1010", fingerprint = "fp") => ({
  draft_id: draftId,
  rfq_id: rfq,
  lines_fingerprint: fingerprint,
  created_at: at(iso),
});

const incoming = (iso: string, rfq = "RFQ-1010", fingerprint = "fp") => ({
  draft_id: "DQ-24110",
  rfq_id: rfq,
  lines_fingerprint: fingerprint,
  created_at: at(iso),
});

test("should point to the original when the same RFQ and lines arrive within 24 hours", () => {
  // Arrange
  const originals = [original("DQ-24102", "2026-10-12T08:11:00-05:00")];

  // Act
  const duplicateOf = findDuplicateOf(incoming("2026-10-12T09:25:00-05:00"), originals, 24);

  // Assert
  assert.equal(duplicateOf, "DQ-24102");
});

test("should not be a duplicate when the original arrived more than 24 hours earlier", () => {
  // Arrange
  const originals = [original("DQ-24102", "2026-10-11T08:00:00-05:00")];

  // Act
  const duplicateOf = findDuplicateOf(incoming("2026-10-12T09:25:00-05:00"), originals, 24);

  // Assert
  assert.equal(duplicateOf, null);
});

test("should be a duplicate when the original arrived exactly 24 hours earlier", () => {
  // Arrange
  const originals = [original("DQ-24102", "2026-10-11T09:25:00-05:00")];

  // Act
  const duplicateOf = findDuplicateOf(incoming("2026-10-12T09:25:00-05:00"), originals, 24);

  // Assert
  assert.equal(duplicateOf, "DQ-24102");
});

test("should not be a duplicate when the lines differ", () => {
  // Arrange
  const originals = [original("DQ-24102", "2026-10-12T08:11:00-05:00", "RFQ-1010", "other")];

  // Act
  const duplicateOf = findDuplicateOf(incoming("2026-10-12T09:25:00-05:00"), originals, 24);

  // Assert
  assert.equal(duplicateOf, null);
});

test("should not be a duplicate when the RFQ differs even if the lines match", () => {
  // Arrange
  const originals = [original("DQ-24102", "2026-10-12T08:11:00-05:00", "RFQ-9999")];

  // Act
  const duplicateOf = findDuplicateOf(incoming("2026-10-12T09:25:00-05:00"), originals, 24);

  // Assert
  assert.equal(duplicateOf, null);
});

test("should ignore a candidate that arrived after the draft being checked", () => {
  // Arrange
  const originals = [original("DQ-24200", "2026-10-12T10:00:00-05:00")];

  // Act
  const duplicateOf = findDuplicateOf(incoming("2026-10-12T09:25:00-05:00"), originals, 24);

  // Assert
  assert.equal(duplicateOf, null);
});

test("should point to the earliest original when several match", () => {
  // Arrange
  const originals = [
    original("DQ-B", "2026-10-12T09:00:00-05:00"),
    original("DQ-A", "2026-10-12T08:00:00-05:00"),
  ];

  // Act
  const duplicateOf = findDuplicateOf(incoming("2026-10-12T09:25:00-05:00"), originals, 24);

  // Assert
  assert.equal(duplicateOf, "DQ-A");
});

test("should never match the draft against itself when it is already stored", () => {
  // Arrange
  const originals = [original("DQ-24110", "2026-10-12T09:25:00-05:00")];

  // Act
  const duplicateOf = findDuplicateOf(incoming("2026-10-12T09:25:00-05:00"), originals, 24);

  // Assert
  assert.equal(duplicateOf, null);
});

test("should produce the same fingerprint when the same lines come in a different order", () => {
  // Arrange
  const first = [line(1, "A", 3), line(2, "B", 5)];
  const second = [line(1, "B", 5), line(2, "A", 3)];

  // Act and Assert
  assert.equal(linesFingerprint(first), linesFingerprint(second));
});

test("should produce a different fingerprint when a quantity changes", () => {
  // Arrange
  const first = [line(1, "A", 3)];
  const second = [line(1, "A", 4)];

  // Act and Assert
  assert.notEqual(linesFingerprint(first), linesFingerprint(second));
});
