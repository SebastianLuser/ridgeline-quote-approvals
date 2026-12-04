import pg from "pg";
import { resetAndLoadReporting } from "../adapters/reporting-loader.ts";
import { loadEnv } from "../config.ts";

const REPORTING_DIR = process.env.REPORTING_DIR ?? "data-pack/reporting_db";

async function main(): Promise<void> {
  const env = loadEnv();
  if (!env.databaseAdminUrl) throw new Error("environment variable DATABASE_ADMIN_URL is required");
  const pool = new pg.Pool({ connectionString: env.databaseAdminUrl });
  try {
    const counts = await resetAndLoadReporting(pool, {
      reportingDir: REPORTING_DIR,
      schemaPath: "db/schema.sql",
    });
    for (const [table, count] of Object.entries(counts)) {
      console.log(`reporting.${table}: ${count} rows`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(`db:setup failed: ${(error as Error).message}`);
  process.exitCode = 1;
});
