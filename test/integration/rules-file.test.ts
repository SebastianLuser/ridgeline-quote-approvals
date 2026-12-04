import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, loadRules } from "../../src/config.ts";

test("should load the shipped rules file when it is validated at startup", () => {
  // Arrange
  const path = "config/approval_rules.json";

  // Act
  const rules = loadRules(path);

  // Assert
  assert.deepEqual(
    rules.approval_tiers.map((tier) => tier.tier),
    ["vp", "regional_manager"],
  );
  assert.equal(rules.duplicate_window_hours, 24);
});

test("should fail with a config error when the rules file does not exist", () => {
  // Arrange
  const path = "config/missing.json";

  // Act and Assert
  assert.throws(() => loadRules(path), ConfigError);
});
