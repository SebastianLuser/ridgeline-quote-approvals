import type { QuoteRepo, ReportingRepo, StockClient } from "../../src/app/ports.ts";
import type { ProcessDeps } from "../../src/app/process-draft.ts";
import { parseRules } from "../../src/config.ts";
import type { AuditEntry, QuoteRecord } from "../../src/domain/quote.ts";
import type { ContractPrice, Product, StockResult } from "../../src/domain/types.ts";
import { sampleApprovers } from "./approvers.ts";
import { rulesWith } from "./rules.ts";

export const NOW = new Date("2026-10-12T09:30:00-05:00");

export type FakeWorld = {
  products?: Product[];
  contracts?: Record<string, ContractPrice[]>;
  customers?: Record<string, string>;
  exportedAt?: string;
  stock?: StockResult;
};

export function fakeDeps(world: FakeWorld = {}) {
  const products = new Map((world.products ?? []).map((p) => [p.part_number, p]));
  const customers = world.customers ?? { C1: "West", C2: "Central" };
  const stored: QuoteRecord[] = [];
  const audit: AuditEntry[] = [];
  const stockCalls: string[][] = [];

  const reporting: ReportingRepo = {
    getExportedAt: async () => new Date(world.exportedAt ?? "2026-10-11T02:00:00-05:00"),
    getCustomer: async (id) => (customers[id] ? { customer_id: id, region: customers[id] } : null),
    getProducts: async (parts) => new Map([...products].filter(([part]) => parts.includes(part))),
    getContracts: async (customerId) => world.contracts?.[customerId] ?? [],
    getApprovers: async () => sampleApprovers(),
  };

  const quotes: QuoteRepo & { races: number } = {
    races: 0,
    findByDraftId: async (id) => stored.find((q) => q.draft_id === id) ?? null,
    findDuplicateCandidates: async (rfq, fingerprint) =>
      stored.filter(
        (q) => q.rfq_id === rfq && q.lines_fingerprint === fingerprint && q.status !== "duplicate",
      ),
    insertWithAudit: async (record, entries) => {
      if (stored.some((q) => q.draft_id === record.draft_id)) return false;
      stored.push(record);
      audit.push(...entries);
      return true;
    },
  };

  const stock: StockClient = {
    getStock: async (parts) => {
      stockCalls.push([...parts]);
      return world.stock ?? { status: "ok", readings: new Map(), not_found: new Set() };
    },
  };

  const deps: ProcessDeps = {
    reporting,
    quotes,
    stock,
    rules: parseRules(rulesWith()),
    clock: () => NOW,
  };
  return { deps, stored, audit, stockCalls, quotes };
}

export const draftOf = (overrides: Record<string, unknown> = {}) => ({
  draft_id: "DQ-1",
  rfq_id: "RFQ-1",
  customer_id: "C1",
  created_at: "2026-10-12T08:00:00-05:00",
  prepared_by: "S01",
  proposed_discount_pct: 8,
  lines: [
    {
      line: 1,
      part_number: "A",
      description: "part A",
      quantity: 10,
      unit: "EA",
      extraction_confidence: 0.97,
    },
  ],
  ...overrides,
});
