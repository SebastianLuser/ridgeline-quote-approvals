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
