import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import pg from "pg";
import { createQuoteRepo } from "../adapters/quote-repo.ts";
import { createReportingRepo } from "../adapters/reporting-repo.ts";
import { createStockClient } from "../adapters/stock-client.ts";
import { processDraft } from "../app/process-draft.ts";
import { clockFrom, loadEnv, loadRules } from "../config.ts";
import { type RoutingResult, toRoutingResult } from "../domain/quote.ts";

const DRAFTS_PATH = process.env.DRAFTS_PATH ?? "data-pack/draft_quotes.json";
const OUTPUT_PATH = process.env.OUTPUT_PATH ?? "outputs/routing_results.json";
const SAMPLE_RUN_TIME = new Date("2026-10-12T09:30:00-05:00");

async function main(): Promise<void> {
  const env = loadEnv();
  const pool = new pg.Pool({ connectionString: env.databaseUrl });
  try {
    const deps = {
      reporting: createReportingRepo(pool),
      quotes: createQuoteRepo(pool),
      stock: createStockClient({ baseUrl: env.stockApiUrl }),
      rules: loadRules(env.rulesPath),
      clock: clockFrom(env.now ?? SAMPLE_RUN_TIME),
    };
    const { drafts } = JSON.parse(readFileSync(DRAFTS_PATH, "utf8")) as { drafts: unknown[] };

    const results: RoutingResult[] = [];
    for (const draft of drafts) {
      const { record, created } = await processDraft(deps, draft);
      results.push(toRoutingResult(record));
      const approver = record.approver_id ?? "-";
      console.log(
        `${record.draft_id} ${record.routing_status.padEnd(17)} approver=${approver.padEnd(3)} ` +
          `net=${record.net_total ?? "-"} discount=${record.effective_discount_pct ?? "-"} ` +
          `flags=${record.flags.length}${created ? "" : " (already processed)"}`,
      );
    }

    mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
    writeFileSync(OUTPUT_PATH, `${JSON.stringify(results, null, 2)}\n`);
    console.log(`wrote ${results.length} results to ${OUTPUT_PATH}`);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(`process failed: ${(error as Error).message}`);
  process.exitCode = 1;
});
