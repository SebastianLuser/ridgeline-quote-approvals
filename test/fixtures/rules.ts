export type TierFixture = {
  tier: string;
  approver_role: string;
  approver_scope: string;
  discount_pct_over: number | null;
  net_total_usd_at_least: number | null;
};

export type RulesFixture = {
  schema_version: number;
  approval_tiers: TierFixture[];
  specialist_flags: Record<string, number>;
  duplicate_window_hours: number;
};

export const vpTier = (): TierFixture => ({
  tier: "vp",
  approver_role: "vp_sales",
  approver_scope: "global",
  discount_pct_over: 25,
  net_total_usd_at_least: null,
});

export const managerTier = (): TierFixture => ({
  tier: "regional_manager",
  approver_role: "regional_manager",
  approver_scope: "customer_region",
  discount_pct_over: 15,
  net_total_usd_at_least: 25000,
});

export const flagThresholds = (): Record<string, number> => ({
  min_extraction_confidence: 0.85,
  max_stock_age_hours: 24,
  max_reporting_export_age_hours: 36,
});

export const rulesWith = (overrides: Partial<RulesFixture> = {}): RulesFixture => ({
  schema_version: 1,
  approval_tiers: [vpTier(), managerTier()],
  specialist_flags: flagThresholds(),
  duplicate_window_hours: 24,
  ...overrides,
});
