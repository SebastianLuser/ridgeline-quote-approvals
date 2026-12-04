import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, loadEnv, parseRules } from "../../src/config.ts";
import { flagThresholds, managerTier, rulesWith, vpTier } from "../fixtures/rules.ts";

const baseEnv = {
  DATABASE_URL: "postgres://app",
  DATABASE_ADMIN_URL: "postgres://admin",
  STOCK_API_URL: "http://stock",
};

test("should parse the tiers and thresholds when the rules are valid", () => {
  // Arrange
  const raw = rulesWith();

  // Act
  const rules = parseRules(raw);

  // Assert
  assert.equal(rules.approval_tiers[0]?.tier, "vp");
  assert.equal(rules.approval_tiers[1]?.net_total_usd_at_least, 25000);
  assert.equal(rules.specialist_flags.min_extraction_confidence, 0.85);
});

test("should reject the rules when a tier has an unknown approver role", () => {
  // Arrange
  const raw = rulesWith({ approval_tiers: [{ ...vpTier(), approver_role: "intern" }] });

  // Act and Assert
  assert.throws(() => parseRules(raw), /approver_role/);
});

test("should reject the rules when a flag threshold is missing", () => {
  // Arrange
  const { max_stock_age_hours: _omitted, ...incomplete } = flagThresholds();
  const raw = rulesWith({ specialist_flags: incomplete });

  // Act and Assert
  assert.throws(() => parseRules(raw), /max_stock_age_hours/);
});

test("should reject the rules when a tier has no condition", () => {
  // Arrange
  const tier = { ...managerTier(), discount_pct_over: null, net_total_usd_at_least: null };
  const raw = rulesWith({ approval_tiers: [tier] });

  // Act and Assert
  assert.throws(() => parseRules(raw), ConfigError);
});

test("should reject the rules when the confidence threshold is above 1", () => {
  // Arrange
  const raw = rulesWith({
    specialist_flags: { ...flagThresholds(), min_extraction_confidence: 85 },
  });

  // Act and Assert
  assert.throws(() => parseRules(raw), /at most 1/);
});

test("should name the missing variable when a required setting is absent", () => {
  // Arrange
  const env = { DATABASE_ADMIN_URL: "postgres://admin", STOCK_API_URL: "http://stock" };

  // Act and Assert
  assert.throws(() => loadEnv(env), /DATABASE_URL/);
});

test("should parse NOW and apply defaults when the environment is complete", () => {
  // Arrange
  const env = { ...baseEnv, NOW: "2026-10-12T09:30:00-05:00" };

  // Act
  const loaded = loadEnv(env);

  // Assert
  assert.equal(loaded.now?.toISOString(), "2026-10-12T14:30:00.000Z");
  assert.equal(loaded.rulesPath, "config/approval_rules.json");
  assert.equal(loaded.port, 3000);
});

test("should reject the environment when NOW is not a date", () => {
  // Arrange
  const env = { ...baseEnv, NOW: "yesterday-ish" };

  // Act and Assert
  assert.throws(() => loadEnv(env), /NOW/);
});
