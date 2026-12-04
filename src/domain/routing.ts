import { type Approver, resolveAssignee } from "./approvers.ts";
import type { ApprovalRules, ApprovalTier } from "./rules.ts";
import type { Flag } from "./types.ts";

export type RoutingInput = {
  effectiveDiscountPct: number | null;
  netTotal: number;
  customerRegion: string | null;
  rules: ApprovalRules;
  approvers: ReadonlyMap<string, Approver>;
  today: string;
};

export type RoutingDecision = {
  routing_status: "specialist_only" | "approver_required";
  tier: string | null;
  approver_id: string | null;
  original_approver_id: string | null;
  flags: Flag[];
};

function tierMatches(tier: ApprovalTier, discountPct: number | null, netTotal: number): boolean {
  const byDiscount =
    tier.discount_pct_over !== null && discountPct !== null && discountPct > tier.discount_pct_over;
  const byTotal = tier.net_total_usd_at_least !== null && netTotal >= tier.net_total_usd_at_least;
  return byDiscount || byTotal;
}

function findApprover(
  tier: ApprovalTier,
  region: string | null,
  approvers: ReadonlyMap<string, Approver>,
): Approver | undefined {
  return [...approvers.values()].find(
    (a) =>
      a.role === tier.approver_role && (tier.approver_scope === "global" || a.region === region),
  );
}

export function routeQuote(input: RoutingInput): RoutingDecision {
  const tier = input.rules.approval_tiers.find((t) =>
    tierMatches(t, input.effectiveDiscountPct, input.netTotal),
  );
  if (!tier) {
    return {
      routing_status: "specialist_only",
      tier: null,
      approver_id: null,
      original_approver_id: null,
      flags: [],
    };
  }

  const required = findApprover(tier, input.customerRegion, input.approvers);
  if (!required) {
    return {
      routing_status: "approver_required",
      tier: tier.tier,
      approver_id: null,
      original_approver_id: null,
      flags: [
        {
          line: null,
          reason: `no ${tier.approver_role} found for region ${input.customerRegion ?? "unknown"}`,
        },
      ],
    };
  }

  const assignment = resolveAssignee(required.approver_id, input.approvers, input.today);
  return {
    routing_status: "approver_required",
    tier: tier.tier,
    approver_id: assignment.assignee_id,
    original_approver_id: required.approver_id,
    flags: assignment.flags,
  };
}
