import type { StockReading, StockResult } from "../domain/types.ts";

export type StockClientOptions = {
  baseUrl: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  maxAttempts?: number;
  timeoutMs?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterMs?: number;
};

type Outcome =
  | { kind: "ok"; readings: StockReading[]; notFound: string[] }
  | { kind: "retry"; error: string; retryAfterMs: number }
  | { kind: "fatal"; error: string };

const MAX_PARTS_PER_REQUEST = 50;
const RETRYABLE_CLIENT_STATUSES = new Set([408, 429]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseStockBody(body: unknown): { readings: StockReading[]; notFound: string[] } | null {
  if (!isRecord(body) || !Array.isArray(body.items) || !Array.isArray(body.not_found)) return null;
  const readings: StockReading[] = [];
  for (const item of body.items) {
    if (
      !isRecord(item) ||
      typeof item.part_number !== "string" ||
      typeof item.as_of !== "string" ||
      !isRecord(item.warehouses) ||
      !Object.values(item.warehouses).every((units) => typeof units === "number")
    ) {
      return null;
    }
    readings.push({
      part_number: item.part_number,
      as_of: item.as_of,
      warehouses: item.warehouses as Record<string, number>,
    });
  }
  if (!body.not_found.every((part) => typeof part === "string")) return null;
  return { readings, notFound: body.not_found as string[] };
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

export function createStockClient(options: StockClientOptions) {
  const fetchImpl = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = options.random ?? Math.random;
  const maxAttempts = options.maxAttempts ?? 4;
  const timeoutMs = options.timeoutMs ?? 2000;
  const baseDelayMs = options.baseDelayMs ?? 200;
  const maxDelayMs = options.maxDelayMs ?? 4000;
  const jitterMs = options.jitterMs ?? 100;

  async function attempt(url: string): Promise<Outcome> {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (response.status === 200) {
        const parsed = parseStockBody(await response.json());
        return parsed
          ? { kind: "ok", ...parsed }
          : { kind: "retry", error: "invalid response body", retryAfterMs: 0 };
      }
      if (response.status >= 500 || RETRYABLE_CLIENT_STATUSES.has(response.status)) {
        const body: unknown = await response.json().catch(() => null);
        const seconds = isRecord(body) ? Number(body.retry_after_seconds) : Number.NaN;
        const retryAfterMs = Number.isFinite(seconds) ? seconds * 1000 : 0;
        return { kind: "retry", error: `HTTP ${response.status}`, retryAfterMs };
      }
      return { kind: "fatal", error: `HTTP ${response.status}` };
    } catch (error) {
      return { kind: "retry", error: describe(error), retryAfterMs: 0 };
    }
  }

  async function fetchChunk(parts: string[]): Promise<StockResult> {
    const url = `${options.baseUrl}/v1/stock?part_numbers=${parts.map(encodeURIComponent).join(",")}`;
    let lastError = "no attempt made";
    for (let n = 1; n <= maxAttempts; n++) {
      const outcome = await attempt(url);
      if (outcome.kind === "ok") {
        return {
          status: "ok",
          readings: new Map(outcome.readings.map((r) => [r.part_number, r])),
          not_found: new Set(outcome.notFound),
        };
      }
      lastError = outcome.error;
      if (outcome.kind === "fatal") return { status: "unavailable", attempts: n, error: lastError };
      if (n < maxAttempts) {
        const backoffMs = baseDelayMs * 2 ** (n - 1) + random() * jitterMs;
        await sleep(Math.min(maxDelayMs, Math.max(backoffMs, outcome.retryAfterMs)));
      }
    }
    return { status: "unavailable", attempts: maxAttempts, error: lastError };
  }

  async function getStock(partNumbers: readonly string[]): Promise<StockResult> {
    const unique = [...new Set(partNumbers)];
    const readings = new Map<string, StockReading>();
    const notFound = new Set<string>();
    for (let i = 0; i < unique.length; i += MAX_PARTS_PER_REQUEST) {
      const result = await fetchChunk(unique.slice(i, i + MAX_PARTS_PER_REQUEST));
      if (result.status === "unavailable") return result;
      for (const [part, reading] of result.readings) readings.set(part, reading);
      for (const part of result.not_found) notFound.add(part);
    }
    return { status: "ok", readings, not_found: notFound };
  }

  async function checkHealth(): Promise<boolean> {
    try {
      const response = await fetchImpl(`${options.baseUrl}/v1/health`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  return { getStock, checkHealth };
}
