import type { Draft } from "./quote.ts";
import type { DraftLine } from "./types.ts";

export type DraftParse = { ok: true; draft: Draft } | { ok: false; errors: string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

const isNumberIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;

function parseLine(raw: unknown, index: number, errors: string[]): DraftLine | null {
  const path = `lines[${index}]`;
  if (!isRecord(raw)) {
    errors.push(`${path} must be an object`);
    return null;
  }
  const before = errors.length;
  if (!Number.isInteger(raw.line) || (raw.line as number) < 1) {
    errors.push(`${path}.line must be a positive integer`);
  }
  if (!isText(raw.part_number)) errors.push(`${path}.part_number is required`);
  if (!isNumberIn(raw.quantity, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER)) {
    errors.push(`${path}.quantity must be a positive number`);
  }
  if (!isText(raw.unit)) errors.push(`${path}.unit is required`);
  if (!isNumberIn(raw.extraction_confidence, 0, 1)) {
    errors.push(`${path}.extraction_confidence must be between 0 and 1`);
  }
  if (errors.length > before) return null;
  return {
    line: raw.line as number,
    part_number: raw.part_number as string,
    description: typeof raw.description === "string" ? raw.description : "",
    quantity: raw.quantity as number,
    unit: raw.unit as string,
    extraction_confidence: raw.extraction_confidence as number,
  };
}

export function parseDraft(raw: unknown): DraftParse {
  if (!isRecord(raw)) return { ok: false, errors: ["draft must be a JSON object"] };
  const errors: string[] = [];
  for (const field of ["draft_id", "rfq_id", "customer_id", "prepared_by"] as const) {
    if (!isText(raw[field])) errors.push(`${field} is required`);
  }
  if (!isText(raw.created_at) || Number.isNaN(new Date(raw.created_at).getTime())) {
    errors.push("created_at must be an ISO 8601 timestamp");
  }
  if (!isNumberIn(raw.proposed_discount_pct, 0, 100)) {
    errors.push("proposed_discount_pct must be between 0 and 100");
  }
  const lines: DraftLine[] = [];
  if (!Array.isArray(raw.lines) || raw.lines.length === 0) {
    errors.push("lines must be a non-empty array");
  } else {
    raw.lines.forEach((item, index) => {
      const parsed = parseLine(item, index, errors);
      if (parsed) lines.push(parsed);
    });
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    draft: {
      draft_id: raw.draft_id as string,
      rfq_id: raw.rfq_id as string,
      customer_id: raw.customer_id as string,
      created_at: raw.created_at as string,
      prepared_by: raw.prepared_by as string,
      proposed_discount_pct: raw.proposed_discount_pct as number,
      lines,
    },
  };
}
