import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDraft } from "../../src/domain/draft.ts";
import { draftOf } from "../fixtures/fakes.ts";

test("should accept a well-formed draft and keep its lines when parsing", () => {
  // Arrange
  const raw = draftOf();

  // Act
  const parsed = parseDraft(raw);

  // Assert
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ok && parsed.draft.lines.length, 1);
});

test("should reject a payload that is not an object", () => {
  // Arrange, Act and Assert
  assert.deepEqual(parseDraft([]), { ok: false, errors: ["draft must be a JSON object"] });
  assert.deepEqual(parseDraft(null), { ok: false, errors: ["draft must be a JSON object"] });
});

test("should list the field when a line has a bad quantity, confidence or unit", () => {
  // Arrange
  const line = { line: 1, part_number: "A", quantity: 0, unit: "", extraction_confidence: 1.5 };

  // Act
  const parsed = parseDraft(draftOf({ lines: [line] }));

  // Assert
  assert.equal(parsed.ok, false);
  assert.deepEqual(!parsed.ok && parsed.errors, [
    "lines[0].quantity must be a positive number",
    "lines[0].unit is required",
    "lines[0].extraction_confidence must be between 0 and 1",
  ]);
});

test("should reject a created_at that is not a date", () => {
  // Arrange and Act
  const parsed = parseDraft(draftOf({ created_at: "last tuesday" }));

  // Assert
  assert.equal(parsed.ok, false);
  assert.deepEqual(!parsed.ok && parsed.errors, ["created_at must be an ISO 8601 timestamp"]);
});

test("should reject a line that is not an object", () => {
  // Arrange and Act
  const parsed = parseDraft(draftOf({ lines: ["A"] }));

  // Assert
  assert.deepEqual(!parsed.ok && parsed.errors, ["lines[0] must be an object"]);
});
