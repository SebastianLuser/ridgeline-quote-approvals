import type { DraftLine, Flag, PricedLine } from "./types.ts";

export type QuoteStatus =
  | "pending_specialist"
  | "pending_approver"
  | "approved"
  | "rejected"
  | "sent"
  | "duplicate";

export type RoutingStatus = "specialist_only" | "approver_required" | "duplicate";

export type Draft = {
  draft_id: string;
  rfq_id: string;
  customer_id: string;
  created_at: string;
  prepared_by: string;
  proposed_discount_pct: number;
  lines: DraftLine[];
};

export type QuoteLine = PricedLine & {
  description: string;
  unit: string;
  extraction_confidence: number;
  stock: { warehouses: Record<string, number>; as_of: string } | null;
};

export type QuoteRecord = {
  draft_id: string;
  rfq_id: string;
  customer_id: string;
  prepared_by: string;
  created_at: Date;
  proposed_discount_pct: number;
  lines_fingerprint: string;
  routing_status: RoutingStatus;
  status: QuoteStatus;
  list_total: number | null;
  net_total: number | null;
  effective_discount_pct: number | null;
  specialist_id: string | null;
  approver_id: string | null;
  original_approver_id: string | null;
  duplicate_of: string | null;
  lines: QuoteLine[];
  flags: Flag[];
  approved_snapshot: Record<string, unknown> | null;
  raw_draft: unknown;
  version: number;
  processed_at: Date;
};

export type AuditEntry = {
  draft_id: string | null;
  actor_id: string;
  action: string;
  status_before: string | null;
  status_after: string | null;
  details: Record<string, unknown>;
  at: Date;
};

export type RoutingResult = {
  draft_id: string;
  status: RoutingStatus;
  net_total: number | null;
  effective_discount_pct: number | null;
  approver_id: string | null;
  specialist_review_flags: Flag[];
  duplicate_of: string | null;
};

export function toRoutingResult(record: QuoteRecord): RoutingResult {
  return {
    draft_id: record.draft_id,
    status: record.routing_status,
    net_total: record.net_total,
    effective_discount_pct: record.effective_discount_pct,
    approver_id: record.approver_id,
    specialist_review_flags: record.flags,
    duplicate_of: record.duplicate_of,
  };
}

export function sortFlags(flags: readonly Flag[]): Flag[] {
  return [...flags].sort(
    (a, b) => (a.line ?? Number.POSITIVE_INFINITY) - (b.line ?? Number.POSITIVE_INFINITY),
  );
}
