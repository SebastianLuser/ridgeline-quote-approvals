import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ConflictError,
  ForbiddenError,
  InvalidError,
  NotFoundError,
  UnauthorizedError,
} from "../../src/app/errors.ts";
import {
  authenticate,
  decide,
  getAudit,
  getQuote,
  listQuotes,
  markSent,
  requireSpecialist,
} from "../../src/app/review.ts";
import { sampleApprovers } from "../fixtures/approvers.ts";
import { fakeDeps, quoteRecord } from "../fixtures/fakes.ts";

const people = sampleApprovers();
const as = (id: string) => {
  const person = people.get(id);
  if (!person) throw new Error(`no fixture user ${id}`);
  return person;
};

function setup(overrides: Parameters<typeof quoteRecord>[0] = {}) {
  const world = fakeDeps();
  world.stored.push(quoteRecord(overrides));
  const review = {
    reporting: world.deps.reporting,
    quotes: world.deps.quotes,
    clock: world.deps.clock,
  };
  return { ...world, review };
}

test("should identify the user when the X-User-Id matches the approvers table", async () => {
  // Arrange
  const { review } = setup();

  // Act
  const user = await authenticate(review, "S01");

  // Assert
  assert.equal(user.role, "quote_specialist");
});

test("should reject with unauthorized when the header is missing or the user is unknown", async () => {
  // Arrange
  const { review } = setup();

  // Act and Assert
  await assert.rejects(authenticate(review, undefined), UnauthorizedError);
  await assert.rejects(authenticate(review, "NOBODY"), UnauthorizedError);
});

test("should only let a quote specialist submit drafts", () => {
  // Arrange, Act and Assert
  assert.doesNotThrow(() => requireSpecialist(as("S01")));
  assert.throws(() => requireSpecialist(as("U01")), ForbiddenError);
});

test("should finish an approver_required quote in two steps when the specialist and then the manager approve", async () => {
  // Arrange
  const { review, stored } = setup();

  // Act
  const afterSpecialist = await decide(review, as("S01"), "DQ-1", "approved", "looks right");
  const afterManager = await decide(review, as("U01"), "DQ-1", "approved", null);

  // Assert
  assert.equal(afterSpecialist.status, "pending_approver");
  assert.equal(afterManager.status, "approved");
  assert.equal(stored[0]?.status, "approved");
  assert.ok(afterManager.approved_snapshot);
});

test("should approve a specialist_only quote in one step and freeze the snapshot", async () => {
  // Arrange
  const { review, approvals } = setup({ routing_status: "specialist_only", approver_id: null });

  // Act
  const approved = await decide(review, as("S01"), "DQ-1", "approved", null);

  // Assert
  assert.equal(approved.status, "approved");
  const snapshot = approved.approved_snapshot as { net_total: number; approvals: unknown[] };
  assert.equal(snapshot.net_total, 800);
  assert.equal(snapshot.approvals.length, 1);
  assert.deepEqual(
    approvals.map((a) => [a.step, a.user_id, a.decision]),
    [["specialist", "S01", "approved"]],
  );
});

test("should record status before and after when a decision is audited", async () => {
  // Arrange
  const { review, audit } = setup();

  // Act
  await decide(review, as("S01"), "DQ-1", "approved", "ok");

  // Assert
  const entry = audit.at(-1);
  assert.equal(entry?.action, "approved_specialist");
  assert.equal(entry?.actor_id, "S01");
  assert.equal(entry?.status_before, "pending_specialist");
  assert.equal(entry?.status_after, "pending_approver");
});

test("should refuse and audit the attempt when the manager tries to approve before the specialist", async () => {
  // Arrange
  const { review, stored, audit } = setup();

  // Act and Assert
  await assert.rejects(decide(review, as("U01"), "DQ-1", "approved", null), ForbiddenError);
  assert.equal(stored[0]?.status, "pending_specialist");
  assert.equal(audit.at(-1)?.action, "access_denied");
  assert.equal(audit.at(-1)?.actor_id, "U01");
});

test("should refuse another specialist when the quote is assigned to someone else", async () => {
  // Arrange
  const { review } = setup();

  // Act and Assert
  await assert.rejects(decide(review, as("S02"), "DQ-1", "approved", null), ForbiddenError);
});

test("should refuse a manager from another region when the quote is routed to U01", async () => {
  // Arrange
  const { review } = setup({ status: "pending_approver" });

  // Act and Assert
  await assert.rejects(decide(review, as("U03"), "DQ-1", "approved", null), ForbiddenError);
});

test("should let the backup approve on behalf of the assigned manager when that manager is out of office", async () => {
  // Arrange
  const { review, approvals } = setup({
    status: "pending_approver",
    approver_id: "U02",
    original_approver_id: "U02",
  });

  // Act
  const approved = await decide(review, as("U04"), "DQ-1", "approved", null);

  // Assert
  assert.equal(approved.status, "approved");
  assert.equal(approvals[0]?.user_id, "U04");
  assert.equal(approvals[0]?.on_behalf_of, "U02");
});

test("should let the assigned person approve without an on-behalf-of when they are in the office", async () => {
  // Arrange
  const { review, approvals } = setup({ status: "pending_approver" });

  // Act
  await decide(review, as("U01"), "DQ-1", "approved", null);

  // Assert
  assert.equal(approvals[0]?.on_behalf_of, null);
});

test("should let the backup specialist decide when the assigned specialist is out of office", async () => {
  // Arrange
  const world = fakeDeps();
  const approvers = sampleApprovers();
  const s01 = approvers.get("S01");
  if (!s01) throw new Error("fixture");
  approvers.set("S01", {
    ...s01,
    out_of_office_from: "2026-10-12",
    out_of_office_to: "2026-10-16",
  });
  world.deps.reporting.getApprovers = async () => approvers;
  world.stored.push(quoteRecord());
  const review = {
    reporting: world.deps.reporting,
    quotes: world.deps.quotes,
    clock: world.deps.clock,
  };

  // Act
  const result = await decide(review, as("S02"), "DQ-1", "approved", null);

  // Assert
  assert.equal(result.status, "pending_approver");
  assert.equal(world.approvals[0]?.on_behalf_of, "S01");
});

test("should refuse everyone and audit it when nobody is assigned to the step", async () => {
  // Arrange
  const { review, audit } = setup({ status: "pending_approver", approver_id: null });

  // Act and Assert
  await assert.rejects(decide(review, as("U05"), "DQ-1", "approved", null), /nobody is assigned/);
  assert.equal(audit.at(-1)?.action, "access_denied");
});

test("should reject the quote and store the reason when a reason is given", async () => {
  // Arrange
  const { review, approvals } = setup();

  // Act
  const rejected = await decide(review, as("S01"), "DQ-1", "rejected", "customer cancelled");

  // Assert
  assert.equal(rejected.status, "rejected");
  assert.equal(approvals[0]?.decision, "rejected");
  assert.equal(approvals[0]?.comment, "customer cancelled");
});

test("should require a reason when rejecting", async () => {
  // Arrange
  const { review, stored } = setup();

  // Act and Assert
  await assert.rejects(decide(review, as("S01"), "DQ-1", "rejected", "  "), InvalidError);
  assert.equal(stored[0]?.status, "pending_specialist");
});

test("should answer conflict when the quote is already approved", async () => {
  // Arrange
  const { review } = setup({ status: "approved" });

  // Act and Assert
  await assert.rejects(decide(review, as("S01"), "DQ-1", "approved", null), ConflictError);
});

test("should answer conflict for the second of two concurrent approvals of the same step", async () => {
  // Arrange
  const { review, stored, approvals } = setup();

  // Act
  const results = await Promise.allSettled([
    decide(review, as("S01"), "DQ-1", "approved", null),
    decide(review, as("S01"), "DQ-1", "approved", null),
  ]);

  // Assert
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(approvals.length, 1);
  assert.equal(stored[0]?.status, "pending_approver");
});

test("should answer not found when the quote does not exist", async () => {
  // Arrange
  const { review } = setup();

  // Act and Assert
  await assert.rejects(decide(review, as("S01"), "NOPE", "approved", null), NotFoundError);
  await assert.rejects(getQuote(review, "NOPE"), NotFoundError);
  await assert.rejects(getAudit(review, "NOPE"), NotFoundError);
});

test("should mark an approved quote as sent when the specialist records the channel", async () => {
  // Arrange
  const { review, audit } = setup({ status: "approved" });

  // Act
  const sent = await markSent(review, as("S01"), "DQ-1", { channel: "email", reference: "msg-42" });

  // Assert
  assert.equal(sent.status, "sent");
  assert.equal(audit.at(-1)?.action, "marked_sent");
  assert.deepEqual(audit.at(-1)?.details, {
    channel: "email",
    reference: "msg-42",
    on_behalf_of: null,
  });
});

test("should not mark a quote as sent when it is not approved yet", async () => {
  // Arrange
  const { review } = setup({ status: "pending_approver" });

  // Act and Assert
  await assert.rejects(markSent(review, as("S01"), "DQ-1", { channel: "email" }), ConflictError);
});

test("should require a channel and the right person when marking a quote as sent", async () => {
  // Arrange
  const { review } = setup({ status: "approved" });

  // Act and Assert
  await assert.rejects(markSent(review, as("S01"), "DQ-1", {}), InvalidError);
  await assert.rejects(markSent(review, as("U01"), "DQ-1", { channel: "email" }), ForbiddenError);
});

test("should list only the quotes waiting on the user when mine is true", async () => {
  // Arrange
  const { review, stored } = setup();
  stored.push(quoteRecord({ draft_id: "DQ-2", status: "pending_approver", approver_id: "U01" }));
  stored.push(quoteRecord({ draft_id: "DQ-3", status: "pending_approver", approver_id: "U03" }));

  // Act
  const mine = await listQuotes(review, as("U01"), { mine: true });
  const approved = await listQuotes(review, as("U01"), { status: "pending_approver" });

  // Assert
  assert.deepEqual(
    mine.map((q) => q.draft_id),
    ["DQ-2"],
  );
  assert.deepEqual(
    approved.map((q) => q.draft_id),
    ["DQ-2", "DQ-3"],
  );
});

test("should reject an unknown status filter when listing", async () => {
  // Arrange
  const { review } = setup();

  // Act and Assert
  await assert.rejects(listQuotes(review, as("U01"), { status: "weird" }), InvalidError);
});

test("should hide the raw draft and show approvals when reading a quote", async () => {
  // Arrange
  const { review } = setup();
  await decide(review, as("S01"), "DQ-1", "approved", "ok");

  // Act
  const detail = await getQuote(review, "DQ-1");

  // Assert
  assert.equal("raw_draft" in detail, false);
  assert.equal(detail.approvals.length, 1);
});

test("should return the audit trail in order when reading a quote's audit", async () => {
  // Arrange
  const { review } = setup();
  await decide(review, as("S01"), "DQ-1", "approved", null);
  await decide(review, as("U01"), "DQ-1", "approved", null);

  // Act
  const trail = await getAudit(review, "DQ-1");

  // Assert
  assert.deepEqual(
    trail.map((e) => e.action),
    ["approved_specialist", "approved_approver"],
  );
});
