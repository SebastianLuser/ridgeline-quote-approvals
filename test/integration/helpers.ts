import { type ChildProcess, spawn } from "node:child_process";
import type http from "node:http";
import net from "node:net";
import pg from "pg";
import { createQuoteRepo } from "../../src/adapters/quote-repo.ts";
import { resetAndLoadReporting } from "../../src/adapters/reporting-loader.ts";
import { createReportingRepo } from "../../src/adapters/reporting-repo.ts";
import { createStockClient, type StockClientOptions } from "../../src/adapters/stock-client.ts";
import type { ProcessDeps } from "../../src/app/process-draft.ts";
import { loadRules } from "../../src/config.ts";
import { createServer } from "../../src/http/server.ts";

const SERVER_URL = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://ridgeline@127.0.0.1:5433";
const TEST_DATABASE = "ridgeline_test";
export const FIXED_NOW = new Date("2026-10-12T09:30:00-05:00");

function databaseUrl(user: string, database: string): string {
  const url = new URL(SERVER_URL);
  url.username = user;
  url.pathname = `/${database}`;
  return url.toString();
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

export async function startMockStock(failureRate = 0): Promise<{ url: string; stop: () => void }> {
  const port = await freePort();
  const child: ChildProcess = spawn("python", ["data-pack/mock_stock_api.py"], {
    env: {
      ...process.env,
      PORT: String(port),
      MOCK_FAILURE_RATE: String(failureRate),
      MOCK_LATENCY_MS: "0",
    },
    stdio: "ignore",
  });
  const url = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      if ((await fetch(`${url}/v1/health`)).ok) return { url, stop: () => child.kill() };
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  child.kill();
  throw new Error("mock stock API did not start: is python on the PATH?");
}

async function ensureTestDatabase(): Promise<void> {
  const pool = new pg.Pool({ connectionString: databaseUrl("ridgeline", "postgres") });
  try {
    const { rowCount } = await pool.query("SELECT 1 FROM pg_database WHERE datname = $1", [
      TEST_DATABASE,
    ]);
    if (rowCount === 0) await pool.query(`CREATE DATABASE ${TEST_DATABASE}`);
  } finally {
    await pool.end();
  }
}

export type Reply<T> = { status: number; body: T };

export type World = {
  baseUrl: string;
  deps: ProcessDeps;
  adminPool: pg.Pool;
  appPool: pg.Pool;
  call: <T = Record<string, unknown>>(
    path: string,
    options?: { method?: string; user?: string; body?: unknown },
  ) => Promise<Reply<T>>;
  stop: () => Promise<void>;
};

export async function startWorld(
  options: { stockUrl?: string; stockOptions?: Partial<StockClientOptions> } = {},
): Promise<World> {
  await ensureTestDatabase();
  const adminPool = new pg.Pool({ connectionString: databaseUrl("ridgeline", TEST_DATABASE) });
  await resetAndLoadReporting(adminPool, {
    reportingDir: "data-pack/reporting_db",
    schemaPath: "db/schema.sql",
  });
  const appPool = new pg.Pool({ connectionString: databaseUrl("quote_app", TEST_DATABASE) });

  const mock = options.stockUrl ? null : await startMockStock(0);
  const stock = createStockClient({
    baseUrl: options.stockUrl ?? mock?.url ?? "",
    ...options.stockOptions,
  });
  const reporting = createReportingRepo(appPool);
  const deps: ProcessDeps = {
    reporting,
    quotes: createQuoteRepo(appPool),
    stock,
    rules: loadRules("config/approval_rules.json"),
    clock: () => new Date(FIXED_NOW),
  };
  const server: http.Server = createServer({
    process: deps,
    log: () => {},
    health: async () => ({
      database: true,
      exported_at: await reporting.getExportedAt(),
      stock_api: await stock.checkHealth(),
    }),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    deps,
    adminPool,
    appPool,
    async call(path, callOptions = {}) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: callOptions.method ?? "GET",
        headers: {
          "Content-Type": "application/json",
          ...(callOptions.user ? { "X-User-Id": callOptions.user } : {}),
        },
        body: callOptions.body === undefined ? undefined : JSON.stringify(callOptions.body),
      });
      const text = await response.text();
      return { status: response.status, body: (text ? JSON.parse(text) : null) as never };
    },
    async stop() {
      await new Promise((resolve) => server.close(resolve));
      await appPool.end();
      await adminPool.end();
      mock?.stop();
    },
  };
}
