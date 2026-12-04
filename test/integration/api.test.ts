import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startWorld, type World } from "./helpers.ts";

type Quote = {
  draft_id: string;
  status: string;
  approver_id: string | null;
  approvals: { step: string; user_id: string; on_behalf_of: string | null }[];
  approved_snapshot: Record<string, unknown> | null;
};
type AuditRow = {
  actor_id: string;
  action: string;
  status_before: string | null;
  status_after: string | null;
};

const drafts = (
  JSON.parse(readFileSync("data-pack/draft_quotes.json", "utf8")) as {
    drafts: { draft_id: string }[];
  }
).drafts;
const draft = (id: string) => {
  const found = drafts.find((d) => d.draft_id === id);
  if (!found) throw new Error(`no sample draft ${id}`);
  return found;
};

let world: World;
before(async () => {
  world = await startWorld();
  for (const d of drafts) await world.call("/drafts", { method: "POST", user: "S01", body: d });
});
after(async () => {
  await world.stop();
});

test("should answer 401 when the user header is missing or unknown", async () => {
  // Arrange and Act
  const missing = await world.call("/quotes");
  const unknown = await world.call("/quotes", { user: "HACKER" });

  // Assert
  assert.equal(missing.status, 401);
  assert.equal(unknown.status, 401);
});

test("should answer 403 when a manager submits a draft", async () => {
  // Arrange and Act
  const reply = await world.call("/drafts", {
    method: "POST",
    user: "U01",
    body: draft("DQ-24101"),
  });

  // Assert
  assert.equal(reply.status, 403);
});

test("should answer 422 with every problem when the draft is invalid", async () => {
  // Arrange
  const body = { draft_id: "", lines: [] };

  // Act
  const reply = await world.call<{ details: string[] }>("/drafts", {
    method: "POST",
    user: "S01",
    body,
  });

  // Assert
  assert.equal(reply.status, 422);
  assert.ok(reply.body.details.includes("draft_id is required"));
});

test("should answer 400 when the body is not valid JSON", async () => {
  // Arrange
  const request = {
    method: "POST",
    headers: { "X-User-Id": "S01", "Content-Type": "application/json" },
    body: "{ not json",
  };

  // Act
  const response = await fetch(`${world.baseUrl}/drafts`, request);

  // Assert
  assert.equal(response.status, 400);
});

test("should answer 400 when the URL has a malformed percent escape", async () => {
  // Arrange
  const request = { headers: { "X-User-Id": "S01" } };

  // Act
  const response = await fetch(`${world.baseUrl}/quotes/%E0%A4%A`, request);

  // Assert
  assert.equal(response.status, 400);
});

test("should list the quotes waiting on a manager when mine is true", async () => {
  // Arrange and Act
  const reply = await world.call<{ draft_id: string }[]>(
    "/quotes?status=pending_approver&mine=true",
    {
      user: "U01",
    },
  );

  // Assert
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body, []);
});

test("should finish a quote in two steps and keep a consistent audit trail", async () => {
  // Arrange
  const id = "DQ-24102";

  // Act
  const early = await world.call(`/quotes/${id}/approve`, { method: "POST", user: "U01" });
  const specialist = await world.call<Quote>(`/quotes/${id}/approve`, {
    method: "POST",
    user: "S02",
    body: { comment: "prices checked" },
  });
  const manager = await world.call<Quote>(`/quotes/${id}/approve`, { method: "POST", user: "U01" });
  const trail = await world.call<AuditRow[]>(`/quotes/${id}/audit`, { user: "S01" });

  // Assert
  assert.equal(early.status, 403);
  assert.equal(specialist.body.status, "pending_approver");
  assert.equal(manager.body.status, "approved");
  assert.ok(manager.body.approved_snapshot);
  assert.deepEqual(
    manager.body.approvals.map((a) => `${a.step}:${a.user_id}`),
    ["specialist:S02", "approver:U01"],
  );
  const changes = trail.body.filter((e) => e.status_before !== e.status_after);
  changes.forEach((entry, i) => {
    const previous = changes[i - 1];
    if (previous) assert.equal(entry.status_before, previous.status_after);
  });
  assert.deepEqual(
    trail.body.map((e) => e.action),
    ["draft_received", "quote_routed", "access_denied", "approved_specialist", "approved_approver"],
  );
});

test("should send a Central quote to the backup director when the Central manager is out of office", async () => {
  // Arrange
  const id = "DQ-24106";

  // Act
  const approver = await world.call<Quote>(`/quotes/${id}`, { user: "S03" });
  await world.call(`/quotes/${id}/approve`, { method: "POST", user: "S03" });
  const byOutManager = await world.call(`/quotes/${id}/approve`, { method: "POST", user: "U02" });
  const byBackup = await world.call<Quote>(`/quotes/${id}/approve`, {
    method: "POST",
    user: "U04",
  });

  // Assert
  assert.equal(approver.body.approver_id, "U04");
  assert.equal(byOutManager.status, 403);
  assert.equal(byBackup.body.status, "approved");
});

test("should answer one 200 and one 409 and store one approval when two approvals race", async () => {
  // Arrange
  const id = "DQ-24105";

  // Act
  const replies = await Promise.all([
    world.call(`/quotes/${id}/approve`, { method: "POST", user: "S02" }),
    world.call(`/quotes/${id}/approve`, { method: "POST", user: "S02" }),
  ]);
  const stored = await world.adminPool.query(
    "SELECT count(*)::int AS n FROM app.approvals WHERE draft_id = $1",
    [id],
  );

  // Assert
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
  assert.equal(stored.rows[0].n, 1);
});

test("should require a reason and then reject the quote when a specialist rejects", async () => {
  // Arrange
  const id = "DQ-24108";

  // Act
  const noReason = await world.call(`/quotes/${id}/reject`, { method: "POST", user: "S02" });
  const rejected = await world.call<Quote>(`/quotes/${id}/reject`, {
    method: "POST",
    user: "S02",
    body: { reason: "customer cancelled the RFQ" },
  });
  const again = await world.call(`/quotes/${id}/approve`, { method: "POST", user: "S02" });

  // Assert
  assert.equal(noReason.status, 422);
  assert.equal(rejected.body.status, "rejected");
  assert.equal(again.status, 409);
});

test("should only mark a quote as sent when it is approved", async () => {
  // Arrange
  const notYet = await world.call("/quotes/DQ-24101/mark-sent", {
    method: "POST",
    user: "S01",
    body: { channel: "email" },
  });
  await world.call("/quotes/DQ-24101/approve", { method: "POST", user: "S01" });

  // Act
  const noChannel = await world.call("/quotes/DQ-24101/mark-sent", {
    method: "POST",
    user: "S01",
    body: {},
  });
  const sent = await world.call<Quote>("/quotes/DQ-24101/mark-sent", {
    method: "POST",
    user: "S01",
    body: { channel: "email", reference: "msg-1" },
  });

  // Assert
  assert.equal(notYet.status, 409);
  assert.equal(noChannel.status, 422);
  assert.equal(sent.body.status, "sent");
});

test("should answer 501 when a quote edit is attempted", async () => {
  // Arrange and Act
  const reply = await world.call("/quotes/DQ-24101", { method: "PATCH", user: "S01" });

  // Assert
  assert.equal(reply.status, 501);
});

test("should report health with the reporting export age", async () => {
  // Arrange and Act
  const reply = await world.call<{ status: string; reporting_export: { age_hours: number } }>(
    "/health",
  );

  // Assert
  assert.equal(reply.status, 200);
  assert.equal(reply.body.status, "ok");
  assert.equal(reply.body.reporting_export.age_hours, 31.5);
});
