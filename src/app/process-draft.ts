import { resolveAssignee } from "../domain/approvers.ts";
import { parseDraft } from "../domain/draft.ts";
import { findDuplicateOf, linesFingerprint } from "../domain/duplicates.ts";
import { confidenceFlags, reportingFreshnessFlags, stockFlags } from "../domain/flags.ts";
import { priceLines } from "../domain/pricing.ts";
import {
  type AuditEntry,
  type Draft,
  type QuoteLine,
  type QuoteRecord,
  sortFlags,
} from "../domain/quote.ts";
import { routeQuote } from "../domain/routing.ts";
import type { ApprovalRules } from "../domain/rules.ts";
import { businessDate } from "../domain/time.ts";
import type { Flag, StockResult } from "../domain/types.ts";
import { InvalidError } from "./errors.ts";
import type { QuoteRepo, ReportingRepo, StockClient } from "./ports.ts";

export type ProcessDeps = {
  reporting: ReportingRepo;
  quotes: QuoteRepo;
  stock: StockClient;
  rules: ApprovalRules;
  clock: () => Date;
};

export type ProcessResult = { record: QuoteRecord; created: boolean };

const SYSTEM = "system";

function baseRecord(draft: Draft, raw: unknown, fingerprint: string, now: Date) {
  return {
    draft_id: draft.draft_id,
    rfq_id: draft.rfq_id,
    customer_id: draft.customer_id,
    prepared_by: draft.prepared_by,
    created_at: new Date(draft.created_at),
    proposed_discount_pct: draft.proposed_discount_pct,
    lines_fingerprint: fingerprint,
    approved_snapshot: null,
    raw_draft: raw,
    version: 1,
    processed_at: now,
  };
}

function duplicateRecord(
  draft: Draft,
  raw: unknown,
  fingerprint: string,
  now: Date,
  duplicateOf: string,
): { record: QuoteRecord; entries: AuditEntry[] } {
  const record: QuoteRecord = {
    ...baseRecord(draft, raw, fingerprint, now),
    routing_status: "duplicate",
    status: "duplicate",
    list_total: null,
    net_total: null,
    effective_discount_pct: null,
    specialist_id: null,
    approver_id: null,
    original_approver_id: null,
    duplicate_of: duplicateOf,
    lines: [],
    flags: [],
  };
  return {
    record,
    entries: [
      received(draft, now),
      {
        draft_id: draft.draft_id,
        actor_id: SYSTEM,
        action: "duplicate_detected",
        status_before: null,
        status_after: "duplicate",
        details: { duplicate_of: duplicateOf },
        at: now,
      },
    ],
  };
}

function received(draft: Draft, now: Date): AuditEntry {
  return {
    draft_id: draft.draft_id,
    actor_id: SYSTEM,
    action: "draft_received",
    status_before: null,
    status_after: null,
    details: {
      rfq_id: draft.rfq_id,
      customer_id: draft.customer_id,
      prepared_by: draft.prepared_by,
    },
    at: now,
  };
}

function quoteLines(
  draft: Draft,
  priced: ReturnType<typeof priceLines>["lines"],
  stock: StockResult,
): QuoteLine[] {
  return priced.map((pricedLine, index) => {
    const draftLine = draft.lines[index];
    const reading = stock.status === "ok" ? stock.readings.get(pricedLine.part_number) : undefined;
    return {
      ...pricedLine,
      description: draftLine?.description ?? "",
      unit: draftLine?.unit ?? "",
      extraction_confidence: draftLine?.extraction_confidence ?? 0,
      stock: reading ? { warehouses: reading.warehouses, as_of: reading.as_of } : null,
    };
  });
}

export async function processDraft(deps: ProcessDeps, raw: unknown): Promise<ProcessResult> {
  const parsed = parseDraft(raw);
  if (!parsed.ok) throw new InvalidError(parsed.errors);
  const draft = parsed.draft;

  const existing = await deps.quotes.findByDraftId(draft.draft_id);
  if (existing) return { record: existing, created: false };

  const now = deps.clock();
  const fingerprint = linesFingerprint(draft.lines);
  const candidates = await deps.quotes.findDuplicateCandidates(draft.rfq_id, fingerprint);
  const duplicateOf = findDuplicateOf(
    { ...draft, lines_fingerprint: fingerprint, created_at: new Date(draft.created_at) },
    candidates,
    deps.rules.duplicate_window_hours,
  );

  const built = duplicateOf
    ? duplicateRecord(draft, raw, fingerprint, now, duplicateOf)
    : await routedRecord(deps, draft, raw, fingerprint, now);

  const inserted = await deps.quotes.insertWithAudit(built.record, built.entries);
  if (inserted) return { record: built.record, created: true };

  const winner = await deps.quotes.findByDraftId(draft.draft_id);
  if (!winner) throw new Error(`draft ${draft.draft_id} vanished after an insert conflict`);
  return { record: winner, created: false };
}

async function routedRecord(
  deps: ProcessDeps,
  draft: Draft,
  raw: unknown,
  fingerprint: string,
  now: Date,
): Promise<{ record: QuoteRecord; entries: AuditEntry[] }> {
  const today = businessDate(now);
  const parts = draft.lines.map((l) => l.part_number);
  const [exportedAt, customer, products, contracts, approvers, stock] = await Promise.all([
    deps.reporting.getExportedAt(),
    deps.reporting.getCustomer(draft.customer_id),
    deps.reporting.getProducts(parts),
    deps.reporting.getContracts(draft.customer_id, parts),
    deps.reporting.getApprovers(),
    deps.stock.getStock(parts),
  ]);

  const pricing = priceLines({
    lines: draft.lines,
    proposedDiscountPct: draft.proposed_discount_pct,
    products,
    customerContracts: contracts,
    today,
  });
  const routing = routeQuote({
    effectiveDiscountPct: pricing.effective_discount_pct,
    netTotal: pricing.net_total,
    customerRegion: customer?.region ?? null,
    rules: deps.rules,
    approvers,
    today,
  });
  const specialist = resolveAssignee(draft.prepared_by, approvers, today);
  const limits = deps.rules.specialist_flags;

  const customerFlags: Flag[] = customer
    ? []
    : [{ line: null, reason: "customer not found in reporting database" }];
  const flags = sortFlags([
    ...reportingFreshnessFlags(exportedAt, now, limits.max_reporting_export_age_hours),
    ...customerFlags,
    ...pricing.flags,
    ...confidenceFlags(draft.lines, limits.min_extraction_confidence),
    ...stockFlags(draft.lines, stock, now, limits.max_stock_age_hours),
    ...routing.flags,
    ...specialist.flags,
  ]);

  const record: QuoteRecord = {
    ...baseRecord(draft, raw, fingerprint, now),
    routing_status: routing.routing_status,
    status: "pending_specialist",
    list_total: pricing.list_total,
    net_total: pricing.net_total,
    effective_discount_pct: pricing.effective_discount_pct,
    specialist_id: specialist.assignee_id,
    approver_id: routing.approver_id,
    original_approver_id: routing.original_approver_id,
    duplicate_of: null,
    lines: quoteLines(draft, pricing.lines, stock),
    flags,
  };
  const entries: AuditEntry[] = [
    received(draft, now),
    {
      draft_id: draft.draft_id,
      actor_id: SYSTEM,
      action: "quote_routed",
      status_before: null,
      status_after: "pending_specialist",
      details: {
        routing_status: routing.routing_status,
        tier: routing.tier,
        approver_id: routing.approver_id,
        original_approver_id: routing.original_approver_id,
        specialist_id: specialist.assignee_id,
        net_total: pricing.net_total,
        effective_discount_pct: pricing.effective_discount_pct,
        flags: flags.length,
      },
      at: now,
    },
  ];
  return { record, entries };
}
