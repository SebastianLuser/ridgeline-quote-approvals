import type { Approver } from "../domain/approvers.ts";
import type { DuplicateCandidate } from "../domain/duplicates.ts";
import type { AuditEntry, QuoteRecord, QuoteStatus } from "../domain/quote.ts";
import type { ContractPrice, Product, StockResult } from "../domain/types.ts";

export interface ReportingRepo {
  getExportedAt(): Promise<Date>;
  getCustomer(customerId: string): Promise<{ customer_id: string; region: string } | null>;
  getProducts(partNumbers: readonly string[]): Promise<Map<string, Product>>;
  getContracts(customerId: string, partNumbers: readonly string[]): Promise<ContractPrice[]>;
  getApprovers(): Promise<Map<string, Approver>>;
}

export type ApprovalRow = {
  draft_id: string;
  step: "specialist" | "approver";
  user_id: string;
  on_behalf_of: string | null;
  decision: "approved" | "rejected";
  comment: string | null;
  decided_at: Date;
};

export type AuditRecord = AuditEntry & { id: number };

export type QuoteFilter = { status?: QuoteStatus; assignedTo?: string };

export type TransitionInput = {
  draft_id: string;
  expected_status: QuoteStatus;
  new_status: QuoteStatus;
  approval: ApprovalRow | null;
  snapshot: Record<string, unknown> | null;
  audit: AuditEntry;
};

export interface QuoteRepo {
  findByDraftId(draftId: string): Promise<QuoteRecord | null>;
  findDuplicateCandidates(rfqId: string, fingerprint: string): Promise<DuplicateCandidate[]>;
  /** Stores the quote and its audit entries together; false when the draft_id already exists. */
  insertWithAudit(record: QuoteRecord, entries: readonly AuditEntry[]): Promise<boolean>;
  list(filter: QuoteFilter): Promise<QuoteRecord[]>;
  getApprovals(draftId: string): Promise<ApprovalRow[]>;
  getAudit(draftId: string): Promise<AuditRecord[]>;
  appendAudit(entry: AuditEntry): Promise<void>;
  /** Moves a quote between statuses only if it is still in expected_status; null when it is not. */
  transition(input: TransitionInput): Promise<QuoteRecord | null>;
}

export interface StockClient {
  getStock(partNumbers: readonly string[]): Promise<StockResult>;
}
