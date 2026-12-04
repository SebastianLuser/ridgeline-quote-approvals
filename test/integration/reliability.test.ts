import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startWorld, type World } from "./helpers.ts";

type Submitted = {
  status: string;
  quote_status: string;
  specialist_review_flags: { line: number | null; reason: string }[];
};

const drafts = (
  JSON.parse(readFileSync("data-pack/draft_quotes.json", "utf8")) as {
    drafts: { draft_id: string }[];
  }
).drafts;
const sample = (index: number) => {
  const found = drafts[index];
  if (!found) throw new Error(`no sample draft at ${index}`);
  return found;
};

let stockDown: World;
before(async () => {
  stockDown = await startWorld({
    stockUrl: "http://127.0.0.1:1",
    stockOptions: { sleep: async () => {}, maxAttempts: 3 },
  });
});
after(async () => {
  await stockDown.stop();
});

test("should still route the quote and flag it when the stock API is down", async () => {
  // Arrange
  const draft = sample(1);

  // Act
  const reply = await stockDown.call<Submitted>("/drafts", {
    method: "POST",
    user: "S01",
    body: draft,
  });

  // Assert
  assert.equal(reply.status, 201);
  assert.equal(reply.body.status, "approver_required");
  assert.equal(reply.body.quote_status, "pending_specialist");
  assert.deepEqual(reply.body.specialist_review_flags, [
    { line: null, reason: "stock unavailable after retries" },
  ]);
});

test("should report the stock API as unreachable in health when it is down", async () => {
  // Arrange and Act
  const reply = await stockDown.call<{ status: string; stock_api: string }>("/health");

  // Assert
  assert.equal(reply.status, 200);
  assert.equal(reply.body.stock_api, "unreachable");
});

test("should flag every quote when the reporting export is a day and a half old", async () => {
  // Arrange
  await stockDown.adminPool.query(
    "UPDATE reporting.export_metadata SET exported_at = '2026-10-10T20:00:00-05:00'",
  );

  // Act
  const reply = await stockDown.call<Submitted>("/drafts", {
    method: "POST",
    user: "S01",
    body: sample(0),
  });

  // Assert
  assert.ok(
    reply.body.specialist_review_flags.some((f) => f.reason === "reporting export is 37.5 h old"),
  );
});

test("should not let the service role write to the reporting schema", async () => {
  // Arrange and Act
  const attempt = stockDown.appPool.query(
    "INSERT INTO reporting.customers (customer_id, name, region) VALUES ('X', 'x', 'West')",
  );

  // Assert
  await assert.rejects(attempt, /permission denied/);
});

test("should not let the service role change or delete audit entries", async () => {
  // Arrange
  const update = () => stockDown.appPool.query("UPDATE app.audit_log SET actor_id = 'someone'");
  const remove = () => stockDown.appPool.query("DELETE FROM app.audit_log");

  // Act and Assert
  await assert.rejects(update, /permission denied/);
  await assert.rejects(remove, /permission denied/);
});

test("should not let the service role delete an approval or a quote", async () => {
  // Arrange
  const approvals = () => stockDown.appPool.query("DELETE FROM app.approvals");
  const quotes = () => stockDown.appPool.query("DELETE FROM app.quotes");

  // Act and Assert
  await assert.rejects(approvals, /permission denied/);
  await assert.rejects(quotes, /permission denied/);
});
