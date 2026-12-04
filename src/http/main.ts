import pg from "pg";
import { createQuoteRepo } from "../adapters/quote-repo.ts";
import { createReportingRepo } from "../adapters/reporting-repo.ts";
import { createStockClient } from "../adapters/stock-client.ts";
import { clockFrom, loadEnv, loadRules } from "../config.ts";
import { createServer } from "./server.ts";

const env = loadEnv();
const pool = new pg.Pool({ connectionString: env.databaseUrl });
pool.on("error", (error) => {
  console.error(
    JSON.stringify({ level: "error", message: `idle database client: ${error.message}` }),
  );
});
const reporting = createReportingRepo(pool);
const stock = createStockClient({ baseUrl: env.stockApiUrl });

const server = createServer({
  process: {
    reporting,
    quotes: createQuoteRepo(pool),
    stock,
    rules: loadRules(env.rulesPath),
    clock: clockFrom(env.now),
  },
  health: async () => {
    const [exportedAt, stockApi] = await Promise.all([
      reporting.getExportedAt().catch(() => null),
      stock.checkHealth(),
    ]);
    return { database: exportedAt !== null, exported_at: exportedAt, stock_api: stockApi };
  },
});

server.listen(env.port, "127.0.0.1", () => {
  console.log(`quote approvals listening on http://127.0.0.1:${env.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => pool.end().then(() => process.exit(0)));
  });
}
