import { readFileSync } from "node:fs";

export type ApproverScope = "global" | "customer_region";

export type ApprovalTier = {
  tier: string;
  approver_role: string;
  approver_scope: ApproverScope;
  discount_pct_over: number | null;
  net_total_usd_at_least: number | null;
};

export type ApprovalRules = {
  schema_version: 1;
  approval_tiers: ApprovalTier[];
  specialist_flags: {
    min_extraction_confidence: number;
    max_stock_age_hours: number;
    max_reporting_export_age_hours: number;
  };
  duplicate_window_hours: number;
};

export type Env = {
  databaseUrl: string;
  databaseAdminUrl: string;
  stockApiUrl: string;
  rulesPath: string;
  now: Date | null;
  port: number;
};

const KNOWN_ROLES = ["regional_manager", "sales_operations_director", "vp_sales"];
const SCOPES: ApproverScope[] = ["global", "customer_region"];

export class ConfigError extends Error {}

function fail(message: string): never {
  throw new ConfigError(message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    fail(`${path} must be a non-negative number`);
  }
  return value;
}

function nullableNumber(value: unknown, path: string): number | null {
  return value === null ? null : positiveNumber(value, path);
}

function parseTier(value: unknown, index: number): ApprovalTier {
  const path = `approval_tiers[${index}]`;
  if (!isObject(value)) fail(`${path} must be an object`);
  const { tier, approver_role, approver_scope } = value;
  if (typeof tier !== "string" || tier === "") fail(`${path}.tier must be a non-empty string`);
  if (typeof approver_role !== "string" || !KNOWN_ROLES.includes(approver_role)) {
    fail(`${path}.approver_role must be one of ${KNOWN_ROLES.join(", ")}`);
  }
  if (!SCOPES.includes(approver_scope as ApproverScope)) {
    fail(`${path}.approver_scope must be one of ${SCOPES.join(", ")}`);
  }
  const discount = nullableNumber(value.discount_pct_over, `${path}.discount_pct_over`);
  const netTotal = nullableNumber(value.net_total_usd_at_least, `${path}.net_total_usd_at_least`);
  if (discount === null && netTotal === null) {
    fail(`${path} needs discount_pct_over or net_total_usd_at_least`);
  }
  return {
    tier,
    approver_role,
    approver_scope: approver_scope as ApproverScope,
    discount_pct_over: discount,
    net_total_usd_at_least: netTotal,
  };
}

export function parseRules(raw: unknown): ApprovalRules {
  if (!isObject(raw)) fail("rules must be a JSON object");
  if (raw.schema_version !== 1) fail("schema_version must be 1");
  if (!Array.isArray(raw.approval_tiers)) fail("approval_tiers must be an array");
  const flags = raw.specialist_flags;
  if (!isObject(flags)) fail("specialist_flags must be an object");
  const confidence = positiveNumber(
    flags.min_extraction_confidence,
    "specialist_flags.min_extraction_confidence",
  );
  if (confidence > 1) fail("specialist_flags.min_extraction_confidence must be at most 1");
  return {
    schema_version: 1,
    approval_tiers: raw.approval_tiers.map(parseTier),
    specialist_flags: {
      min_extraction_confidence: confidence,
      max_stock_age_hours: positiveNumber(
        flags.max_stock_age_hours,
        "specialist_flags.max_stock_age_hours",
      ),
      max_reporting_export_age_hours: positiveNumber(
        flags.max_reporting_export_age_hours,
        "specialist_flags.max_reporting_export_age_hours",
      ),
    },
    duplicate_window_hours: positiveNumber(raw.duplicate_window_hours, "duplicate_window_hours"),
  };
}

export function loadRules(path: string): ApprovalRules {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`cannot read rules file ${path}: ${(error as Error).message}`);
  }
  return parseRules(raw);
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) fail(`environment variable ${name} is required`);
  return value;
}

export function loadEnv(env: NodeJS.ProcessEnv = process.env): Env {
  const nowRaw = env.NOW;
  const now = nowRaw ? new Date(nowRaw) : null;
  if (now && Number.isNaN(now.getTime())) fail("NOW must be an ISO 8601 timestamp");
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port <= 0) fail("PORT must be a positive integer");
  return {
    databaseUrl: required(env, "DATABASE_URL"),
    databaseAdminUrl: required(env, "DATABASE_ADMIN_URL"),
    stockApiUrl: required(env, "STOCK_API_URL"),
    rulesPath: env.RULES_PATH ?? "config/approval_rules.json",
    now,
    port,
  };
}

export type Clock = () => Date;

export function clockFrom(now: Date | null): Clock {
  return now ? () => new Date(now) : () => new Date();
}
