import type pg from "pg";
import type { ReportingRepo } from "../app/ports.ts";
import type { Approver } from "../domain/approvers.ts";
import type { ContractPrice, Product } from "../domain/types.ts";

export function createReportingRepo(pool: pg.Pool): ReportingRepo {
  return {
    async getExportedAt() {
      const { rows } = await pool.query<{ exported_at: Date }>(
        "SELECT exported_at FROM reporting.export_metadata ORDER BY exported_at DESC LIMIT 1",
      );
      const row = rows[0];
      if (!row) throw new Error("reporting.export_metadata is empty: run npm run db:setup");
      return row.exported_at;
    },

    async getCustomer(customerId) {
      const { rows } = await pool.query<{ customer_id: string; region: string }>(
        "SELECT customer_id, region FROM reporting.customers WHERE customer_id = $1",
        [customerId],
      );
      return rows[0] ?? null;
    },

    async getProducts(partNumbers) {
      const { rows } = await pool.query<{ part_number: string; list_price: string }>(
        "SELECT part_number, list_price FROM reporting.products WHERE part_number = ANY($1)",
        [partNumbers],
      );
      return new Map<string, Product>(
        rows.map((r) => [
          r.part_number,
          { part_number: r.part_number, list_price: Number(r.list_price) },
        ]),
      );
    },

    async getContracts(customerId, partNumbers) {
      const { rows } = await pool.query<{
        part_number: string;
        contract_price: string;
        valid_from: string;
        valid_to: string;
      }>(
        `SELECT part_number, contract_price, valid_from::text, valid_to::text
           FROM reporting.contract_prices
          WHERE customer_id = $1 AND part_number = ANY($2)`,
        [customerId, partNumbers],
      );
      return rows.map(
        (r): ContractPrice => ({
          part_number: r.part_number,
          contract_price: Number(r.contract_price),
          valid_from: r.valid_from,
          valid_to: r.valid_to,
        }),
      );
    },

    async getApprovers() {
      const { rows } = await pool.query<Approver>(
        `SELECT approver_id, name, role, region, backup_approver_id,
                out_of_office_from::text, out_of_office_to::text
           FROM reporting.approvers`,
      );
      return new Map(rows.map((r) => [r.approver_id, r]));
    },
  };
}
