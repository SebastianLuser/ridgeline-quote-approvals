import assert from "node:assert/strict";
import { test } from "node:test";
import { canActFor, isOutOfOffice, resolveAssignee } from "../../src/domain/approvers.ts";
import { outOfOffice, sampleApprovers } from "../fixtures/approvers.ts";

const TODAY = "2026-10-12";

test("should treat both ends of the out-of-office range as out when checking a date", () => {
  // Arrange
  const u02 = sampleApprovers().get("U02");

  // Act and Assert
  assert.equal(u02 && isOutOfOffice(u02, "2026-10-12"), true);
  assert.equal(u02 && isOutOfOffice(u02, "2026-10-16"), true);
  assert.equal(u02 && isOutOfOffice(u02, "2026-10-11"), false);
  assert.equal(u02 && isOutOfOffice(u02, "2026-10-17"), false);
});

test("should assign the person themselves when they are in the office", () => {
  // Arrange and Act
  const assignment = resolveAssignee("S01", sampleApprovers(), TODAY);

  // Assert
  assert.deepEqual(assignment, { assignee_id: "S01", flags: [] });
});

test("should assign the backup specialist when the preparer is out of office", () => {
  // Arrange
  const approvers = sampleApprovers();
  approvers.set("S01", outOfOffice(approvers, "S01"));

  // Act
  const assignment = resolveAssignee("S01", approvers, TODAY);

  // Assert
  assert.equal(assignment.assignee_id, "S02");
});

test("should stop and flag the quote when specialist backups form a cycle and all are out", () => {
  // Arrange
  const approvers = sampleApprovers();
  for (const id of ["S01", "S02", "S03"]) approvers.set(id, outOfOffice(approvers, id));

  // Act
  const assignment = resolveAssignee("S01", approvers, TODAY);

  // Assert
  assert.equal(assignment.assignee_id, null);
  assert.match(assignment.flags[0]?.reason ?? "", /S01 -> S02 -> S03 are out of office/);
});

test("should report an unknown person when the id is not in the approvers table", () => {
  // Arrange and Act
  const assignment = resolveAssignee("NOBODY", sampleApprovers(), TODAY);

  // Assert
  assert.equal(assignment.assignee_id, null);
  assert.equal(assignment.flags[0]?.reason, "approver NOBODY not found");
});

test("should let the assigned person act when they are in the office", () => {
  // Arrange and Act
  const allowed = canActFor("U01", "U01", sampleApprovers(), TODAY);

  // Assert
  assert.equal(allowed, true);
});

test("should let the backup act when the assigned person is out of office on the decision date", () => {
  // Arrange and Act
  const allowed = canActFor("U04", "U02", sampleApprovers(), TODAY);

  // Assert
  assert.equal(allowed, true);
});

test("should not let the backup act when the assigned person is in the office", () => {
  // Arrange and Act
  const allowed = canActFor("U04", "U01", sampleApprovers(), TODAY);

  // Assert
  assert.equal(allowed, false);
});

test("should not let an unrelated user act when the assigned person is out of office", () => {
  // Arrange and Act
  const allowed = canActFor("U03", "U02", sampleApprovers(), TODAY);

  // Assert
  assert.equal(allowed, false);
});
