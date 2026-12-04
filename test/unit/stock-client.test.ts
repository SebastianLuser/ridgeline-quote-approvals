import assert from "node:assert/strict";
import { test } from "node:test";
import { createStockClient } from "../../src/adapters/stock-client.ts";

const okBody = (parts: string[], notFound: string[] = []) => ({
  items: parts.map((part) => ({
    part_number: part,
    warehouses: { DAL: 1, PHX: 2, ATL: 3 },
    as_of: "2026-10-12T08:00:00-05:00",
  })),
  not_found: notFound,
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const unavailable = () => json(503, { error: "service_unavailable", retry_after_seconds: 2 });

type Step = Response | Error;

function harness(steps: Step[]) {
  const urls: string[] = [];
  const sleeps: number[] = [];
  const stubFetch = (async (url: string | URL | Request) => {
    urls.push(String(url));
    const step = steps[urls.length - 1] ?? steps[steps.length - 1];
    if (step instanceof Error) throw step;
    return (step as Response).clone();
  }) as typeof fetch;
  const client = createStockClient({
    baseUrl: "http://stock.test",
    fetch: stubFetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 0,
  });
  return { client, urls, sleeps };
}

test("should return the readings and not-found parts when the first call succeeds", async () => {
  // Arrange
  const { client, urls, sleeps } = harness([json(200, okBody(["A"], ["B"]))]);

  // Act
  const result = await client.getStock(["A", "B"]);

  // Assert
  assert.equal(result.status, "ok");
  assert.ok(result.status === "ok" && result.readings.has("A"));
  assert.ok(result.status === "ok" && result.not_found.has("B"));
  assert.deepEqual(urls, ["http://stock.test/v1/stock?part_numbers=A,B"]);
  assert.deepEqual(sleeps, []);
});

test("should succeed on the third attempt when the first two calls return 503", async () => {
  // Arrange
  const { client, urls } = harness([unavailable(), unavailable(), json(200, okBody(["A"]))]);

  // Act
  const result = await client.getStock(["A"]);

  // Assert
  assert.equal(result.status, "ok");
  assert.equal(urls.length, 3);
});

test("should report unavailable after four attempts when every call returns 503", async () => {
  // Arrange
  const { client, urls } = harness([unavailable()]);

  // Act
  const result = await client.getStock(["A"]);

  // Assert
  assert.deepEqual(result, { status: "unavailable", attempts: 4, error: "HTTP 503" });
  assert.equal(urls.length, 4);
});

test("should retry when the API answers 429 or 408 and then succeed", async () => {
  // Arrange
  const { client, urls } = harness([
    json(429, { error: "rate_limited" }),
    json(408, { error: "timeout" }),
    json(200, okBody(["A"])),
  ]);

  // Act
  const result = await client.getStock(["A"]);

  // Assert
  assert.equal(result.status, "ok");
  assert.equal(urls.length, 3);
});

test("should wait at least the retry-after hint, capped at the maximum delay, when the API asks for it", async () => {
  // Arrange
  const { client, sleeps } = harness([unavailable()]);

  // Act
  await client.getStock(["A"]);

  // Assert
  assert.deepEqual(sleeps, [2000, 2000, 2000]);
});

test("should back off exponentially when the API gives no retry-after hint", async () => {
  // Arrange
  const { client, sleeps } = harness([json(502, { error: "bad_gateway" })]);

  // Act
  await client.getStock(["A"]);

  // Assert
  assert.deepEqual(sleeps, [200, 400, 800]);
});

test("should retry when a call times out", async () => {
  // Arrange
  const timeout = new DOMException("The operation timed out", "TimeoutError");
  const { client, urls } = harness([timeout, json(200, okBody(["A"]))]);

  // Act
  const result = await client.getStock(["A"]);

  // Assert
  assert.equal(result.status, "ok");
  assert.equal(urls.length, 2);
});

test("should retry when the response body is not the expected shape", async () => {
  // Arrange
  const { client, urls } = harness([json(200, { items: "nope" }), json(200, okBody(["A"]))]);

  // Act
  const result = await client.getStock(["A"]);

  // Assert
  assert.equal(result.status, "ok");
  assert.equal(urls.length, 2);
});

test("should not retry when the API rejects the request with a client error", async () => {
  // Arrange
  const { client, urls } = harness([json(400, { error: "bad request" })]);

  // Act
  const result = await client.getStock(["A"]);

  // Assert
  assert.deepEqual(result, { status: "unavailable", attempts: 1, error: "HTTP 400" });
  assert.equal(urls.length, 1);
});

test("should split the request into batches of 50 parts when there are more", async () => {
  // Arrange
  const parts = Array.from({ length: 120 }, (_, i) => `P${i}`);
  const { client, urls } = harness([json(200, okBody([]))]);

  // Act
  await client.getStock(parts);

  // Assert
  assert.equal(urls.length, 3);
});

test("should ask once for a part that appears on several lines when deduplicating", async () => {
  // Arrange
  const { client, urls } = harness([json(200, okBody(["A"]))]);

  // Act
  await client.getStock(["A", "A", "A"]);

  // Assert
  assert.deepEqual(urls, ["http://stock.test/v1/stock?part_numbers=A"]);
});

test("should make no call when there are no parts to look up", async () => {
  // Arrange
  const { client, urls } = harness([json(200, okBody([]))]);

  // Act
  const result = await client.getStock([]);

  // Assert
  assert.equal(result.status, "ok");
  assert.equal(urls.length, 0);
});
