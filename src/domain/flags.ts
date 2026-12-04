import { hoursBetween } from "./time.ts";
import type { DraftLine, Flag, StockResult } from "./types.ts";

export function confidenceFlags(lines: readonly DraftLine[], minConfidence: number): Flag[] {
  return lines
    .filter((l) => l.extraction_confidence < minConfidence)
    .map((l) => ({
      line: l.line,
      reason: `extraction confidence ${l.extraction_confidence.toFixed(2)}`,
    }));
}

export function stockFlags(
  lines: readonly DraftLine[],
  stock: StockResult,
  now: Date,
  maxAgeHours: number,
): Flag[] {
  if (stock.status === "unavailable") {
    return [{ line: null, reason: "stock unavailable after retries" }];
  }
  const flags: Flag[] = [];
  for (const { line, part_number } of lines) {
    if (stock.not_found.has(part_number)) {
      flags.push({ line, reason: "part not found in stock API" });
      continue;
    }
    const reading = stock.readings.get(part_number);
    if (!reading) continue;
    if (Object.values(reading.warehouses).every((units) => units <= 0)) {
      flags.push({ line, reason: "out of stock in all warehouses" });
    }
    const ageHours = hoursBetween(new Date(reading.as_of), now);
    if (ageHours > maxAgeHours) {
      flags.push({
        line,
        reason: `stale stock reading (${ageHours.toFixed(1)} h old, as of ${reading.as_of})`,
      });
    }
  }
  return flags;
}

export function reportingFreshnessFlags(exportedAt: Date, now: Date, maxAgeHours: number): Flag[] {
  const ageHours = hoursBetween(exportedAt, now);
  return ageHours > maxAgeHours
    ? [{ line: null, reason: `reporting export is ${ageHours.toFixed(1)} h old` }]
    : [];
}
