import { createHash } from "node:crypto";
import { hoursBetween } from "./time.ts";
import type { DraftLine } from "./types.ts";

export type DuplicateCandidate = {
  draft_id: string;
  rfq_id: string;
  lines_fingerprint: string;
  created_at: Date;
};

export function linesFingerprint(lines: readonly DraftLine[]): string {
  const canonical = lines
    .map((l) => `${l.part_number}:${l.quantity}:${l.unit}`)
    .sort()
    .join("|");
  return createHash("sha256").update(canonical).digest("hex");
}

/** The earliest original with the same RFQ and lines received within the window before this draft. */
export function findDuplicateOf(
  draft: { draft_id: string; rfq_id: string; lines_fingerprint: string; created_at: Date },
  originals: readonly DuplicateCandidate[],
  windowHours: number,
): string | null {
  const matches = originals
    .filter((o) => o.draft_id !== draft.draft_id)
    .filter((o) => o.rfq_id === draft.rfq_id && o.lines_fingerprint === draft.lines_fingerprint)
    .filter((o) => {
      const ageHours = hoursBetween(o.created_at, draft.created_at);
      return ageHours >= 0 && ageHours <= windowHours;
    })
    .sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
  return matches[0]?.draft_id ?? null;
}
