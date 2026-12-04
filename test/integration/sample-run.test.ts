import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import type { RoutingResult } from "../../src/domain/quote.ts";
import { startWorld, type World } from "./helpers.ts";

type SubmitReply = RoutingResult & { quote_status: string };

const drafts = (
  JSON.parse(readFileSync("data-pack/draft_quotes.json", "utf8")) as {
    drafts: { draft_id: string }[];
  }
).drafts;

type Expected = {
  status: string;
  approver: string | null;
  flags: string[];
  net?: number;
  discount?: number;
  duplicateOf?: string;
};

const EXPECTED: Record<string, Expected> = {
  "DQ-24101": { status: "specialist_only", approver: null, flags: [], net: 435.23, discount: 8 },
  "DQ-24102": {
    status: "approver_required",
    approver: "U01",
    flags: [],
    net: 132.46,
    discount: 18,
  },
  "DQ-24103": {
    status: "approver_required",
    approver: "U05",
    flags: ["3:part not found in stock API"],
    net: 728.8,
    discount: 26.22,
  },
  "DQ-24104": {
    status: "approver_required",
    approver: "U05",
    flags: ["1:stale stock reading"],
    net: 2191,
    discount: 30,
  },
  "DQ-24105": {
    status: "specialist_only",
    approver: null,
    flags: ["3:extraction confidence 0.62"],
    net: 471.2,
    discount: 5,
  },
  "DQ-24106": { status: "approver_required", approver: "U04", flags: [], net: 47652, discount: 5 },
  "DQ-24107": {
    status: "approver_required",
    approver: "U01",
    flags: ["1:contract price expired on 2025-12-31"],
    net: 456.54,
    discount: 15.38,
  },
  "DQ-24108": {
    status: "specialist_only",
    approver: null,
    flags: ["1:out of stock in all warehouses"],
    net: 1517.4,
    discount: 10,
  },
  "DQ-24109": {
    status: "approver_required",
    approver: "U04",
    flags: ["3:extraction confidence 0.79", "6:stale stock reading"],
    net: 1409.86,
    discount: 18.36,
  },
  "DQ-24110": { status: "duplicate", approver: null, flags: [], duplicateOf: "DQ-24102" },
};

let world: World;
before(async () => {
  world = await startWorld();
});
after(async () => {
  await world.stop();
});

test("should route the 10 sample drafts as the brief expects when they are submitted in order", async () => {
  // Arrange
  const replies: SubmitReply[] = [];

  // Act
  for (const draft of drafts) {
    const reply = await world.call<SubmitReply>("/drafts", {
      method: "POST",
      user: "S01",
      body: draft,
    });
    assert.equal(reply.status, 201, `${draft.draft_id} should be created`);
    replies.push(reply.body);
  }

  // Assert
  assert.deepEqual(
    replies.map((r) => r.draft_id),
    drafts.map((d) => d.draft_id),
  );
  for (const reply of replies) {
    const expected = EXPECTED[reply.draft_id];
    assert.ok(expected, `no expectation for ${reply.draft_id}`);
    assert.equal(reply.status, expected.status, `${reply.draft_id} status`);
    assert.equal(reply.approver_id, expected.approver, `${reply.draft_id} approver`);
    assert.equal(
      reply.duplicate_of,
      expected.duplicateOf ?? null,
      `${reply.draft_id} duplicate_of`,
    );
    if (expected.net !== undefined)
      assert.equal(reply.net_total, expected.net, `${reply.draft_id} net`);
    if (expected.discount !== undefined) {
      assert.equal(reply.effective_discount_pct, expected.discount, `${reply.draft_id} discount`);
    }
    const flags = reply.specialist_review_flags.map((f) => `${f.line}:${f.reason}`);
    assert.equal(flags.length, expected.flags.length, `${reply.draft_id} flag count`);
    expected.flags.forEach((prefix, i) => {
      assert.ok(flags[i]?.startsWith(prefix), `${reply.draft_id} flag ${i}: ${flags[i]}`);
    });
  }
});

test("should keep exactly one row per draft when the same drafts are submitted again", async () => {
  // Arrange
  const before = await world.adminPool.query("SELECT count(*)::int AS n FROM app.quotes");

  // Act
  const replies = [];
  for (const draft of drafts) {
    replies.push(await world.call("/drafts", { method: "POST", user: "S01", body: draft }));
  }
  const after = await world.adminPool.query("SELECT count(*)::int AS n FROM app.quotes");

  // Assert
  assert.ok(replies.every((r) => r.status === 200));
  assert.equal(before.rows[0].n, 10);
  assert.equal(after.rows[0].n, 10);
});

test("should never create an approval request when a draft is a duplicate", async () => {
  // Arrange and Act
  const detail = await world.call<{ status: string; approvals: unknown[]; lines: unknown[] }>(
    "/quotes/DQ-24110",
    { user: "S01" },
  );

  // Assert
  assert.equal(detail.body.status, "duplicate");
  assert.deepEqual(detail.body.approvals, []);
  assert.deepEqual(detail.body.lines, []);
});
