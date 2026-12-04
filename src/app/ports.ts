import type { Approver } from "../domain/approvers.ts";
import type { DuplicateCandidate } from "../domain/duplicates.ts";
import type { AuditEntry, QuoteRecord } from "../domain/quote.ts";
import type { ContractPrice, Product, StockResult } from "../domain/types.ts";

export interface ReportingRepo {
  getExportedAt(): Promise<Date>;
  getCustomer(customerId: string): Promise<{ customer_id: string; region: string } | null>;
  getProducts(partNumbers: readonly string[]): Promise<Map<string, Product>>;
  getContracts(customerId: string, partNumbers: readonly string[]): Promise<ContractPrice[]>;
  getApprovers(): Promise<Map<string, Approver>>;
}

export interface QuoteRepo {
  findByDraftId(draftId: string): Promise<QuoteRecord | null>;
  findDuplicateCandidates(rfqId: string, fingerprint: string): Promise<DuplicateCandidate[]>;
  /** Stores the quote and its audit entries together; false when the draft_id already exists. */
  insertWithAudit(record: QuoteRecord, entries: readonly AuditEntry[]): Promise<boolean>;
}

export interface StockClient {
  getStock(partNumbers: readonly string[]): Promise<StockResult>;
}
