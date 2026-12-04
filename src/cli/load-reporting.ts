import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { parseCsv } from "../adapters/csv.ts";
import { loadEnv } from "../config.ts";

const REPORTING_DIR = process.env.REPORTING_DIR ?? "data-pack/reporting_db";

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

async function main(): Promise<void> {
  const env = loadEnv();
  if (!env.databaseAdminUrl) throw new Error("environment variable DATABASE_ADMIN_URL is required");
  const pool = new pg.Pool({ connectionString: env.databaseAdminUrl });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(readFileSync("db/schema.sql", "utf8"));
    for (const [table, columns] of Object.entries(TABLES)) {
      const rows = parseCsv(readFileSync(join(REPORTING_DIR, `${table}.csv`), "utf8"));
      await insertRows(client, table, columns, rows);
      console.log(`reporting.${table}: ${rows.length} rows`);
    }
    const metadata = JSON.parse(readFileSync(join(REPORTING_DIR, "export_metadata.json"), "utf8"));
    await client.query("INSERT INTO reporting.export_metadata (exported_at) VALUES ($1)", [
      metadata.exported_at,
    ]);
    console.log(`reporting.export_metadata: exported_at ${metadata.exported_at}`);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(`db:setup failed: ${(error as Error).message}`);
  process.exitCode = 1;
});
