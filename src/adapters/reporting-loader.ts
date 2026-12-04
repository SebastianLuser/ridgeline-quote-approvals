import { readFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { parseCsv } from "./csv.ts";

const TABLES = {
  products: [
    "part_number",
    "description",
    "category",
    "unit",
    "list_price",
    "status",
    "replaced_by",
    "primary_warehouse",
  ],
  customers: ["customer_id", "name", "region", "pricing_tier"],
  contract_prices: ["customer_id", "part_number", "contract_price", "valid_from", "valid_to"],
  approvers: [
    "approver_id",
    "name",
    "role",
    "region",
    "backup_approver_id",
    "out_of_office_from",
    "out_of_office_to",
  ],
} as const;

async function insertRows(
  client: pg.PoolClient,
  table: string,
  columns: readonly string[],
  rows: Record<string, string>[],
): Promise<void> {
  const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");
  const sql = `INSERT INTO reporting.${table} (${columns.join(", ")}) VALUES (${placeholders})`;
  for (const row of rows) {
    await client.query(
      sql,
      columns.map((column) => (row[column] === "" ? null : row[column])),
    );
  }
}

/** Recreates both schemas and loads the nightly export; returns the row count per table. */
export async function resetAndLoadReporting(
  pool: pg.Pool,
  options: { reportingDir: string; schemaPath: string },
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(readFileSync(options.schemaPath, "utf8"));
    for (const [table, columns] of Object.entries(TABLES)) {
      const rows = parseCsv(readFileSync(join(options.reportingDir, `${table}.csv`), "utf8"));
      await insertRows(client, table, columns, rows);
      counts[table] = rows.length;
    }
    const metadata = JSON.parse(
      readFileSync(join(options.reportingDir, "export_metadata.json"), "utf8"),
    );
    await client.query("INSERT INTO reporting.export_metadata (exported_at) VALUES ($1)", [
      metadata.exported_at,
    ]);
    counts.export_metadata = 1;
    await client.query("COMMIT");
    return counts;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
