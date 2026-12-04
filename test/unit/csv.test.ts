import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsv } from "../../src/adapters/csv.ts";

test("should keep commas, quotes and empty cells when fields are quoted and lines end in CRLF", () => {
  // Arrange
  const text =
    'id,description,price\r\nRL1,"Bearing 6201-2RS, sealed",6.10\r\nRL2,"12"" hose",\r\n';

  // Act
  const rows = parseCsv(text);

  // Assert
  assert.deepEqual(rows, [
    { id: "RL1", description: "Bearing 6201-2RS, sealed", price: "6.10" },
    { id: "RL2", description: '12" hose', price: "" },
  ]);
});

test("should skip blank lines when the file has no trailing newline", () => {
  // Arrange
  const text = "a,b\n\n1,2";

  // Act
  const rows = parseCsv(text);

  // Assert
  assert.deepEqual(rows, [{ a: "1", b: "2" }]);
});

test("should return no rows when the text is empty", () => {
  // Arrange and Act
  const rows = parseCsv("");

  // Assert
  assert.deepEqual(rows, []);
});
