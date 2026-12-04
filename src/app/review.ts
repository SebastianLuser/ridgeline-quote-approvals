import { type Approver, canActFor } from "../domain/approvers.ts";
import type { AuditEntry, QuoteRecord, QuoteStatus } from "../domain/quote.ts";
import { businessDate } from "../domain/time.ts";
import {
  ConflictError,
  ForbiddenError,
  InvalidError,
  NotFoundError,
  UnauthorizedError,
} from "./errors.ts";
import type { ApprovalRow, AuditRecord, QuoteRepo, ReportingRepo } from "./ports.ts";

export type ReviewDeps = { reporting: ReportingRepo; quotes: QuoteRepo; clock: () => Date };

export type QuoteSummary = {
  draft_id: string;
  rfq_id: string;
  customer_id: string;
  status: QuoteStatus;
  routing_status: string;
  net_total: number | null;
  effective_discount_pct: number | null;
  specialist_id: string | null;
  approver_id: string | null;
  original_approver_id: string | null;
  duplicate_of: string | null;
  flag_count: number;
  created_at: Date;
};

const STATUSES: QuoteStatus[] = [
  "pending_specialist",
  "pending_approver",
  "approved",
  "rejected",
  "sent",
  "duplicate",
];

export async function authenticate(
  deps: ReviewDeps,
  userId: string | undefined,
): Promise<Approver> {
  if (!userId) throw new UnauthorizedError("X-User-Id header is required");
  const user = (await deps.reporting.getApprovers()).get(userId);
  if (!user) throw new UnauthorizedError(`unknown user ${userId}`);
  return user;
}

export function requireSpecialist(user: Approver): void {
  if (user.role !== "quote_specialist") {
    throw new ForbiddenError("only a quote specialist can submit drafts");
  }
}

function summarize(q: QuoteRecord): QuoteSummary {
  return {
    draft_id: q.draft_id,
    rfq_id: q.rfq_id,
    customer_id: q.customer_id,
    status: q.status,
    routing_status: q.routing_status,
    net_total: q.net_total,
    effective_discount_pct: q.effective_discount_pct,
    specialist_id: q.specialist_id,
    approver_id: q.approver_id,
    original_approver_id: q.original_approver_id,
    duplicate_of: q.duplicate_of,
    flag_count: q.flags.length,
    created_at: q.created_at,
  };
}

export async function listQuotes(
  deps: ReviewDeps,
  user: Approver,
  query: { status?: string; mine?: boolean },
): Promise<QuoteSummary[]> {
  if (query.status !== undefined && !STATUSES.includes(query.status as QuoteStatus)) {
    throw new InvalidError([`status must be one of ${STATUSES.join(", ")}`]);
  }
  const rows = await deps.quotes.list({
    status: query.status as QuoteStatus | undefined,
    assignedTo: query.mine ? user.approver_id : undefined,
  });
  return rows.map(summarize);
}

export async function getQuote(deps: ReviewDeps, draftId: string) {
  const quote = await deps.quotes.findByDraftId(draftId);
  if (!quote) throw new NotFoundError(`quote ${draftId} not found`);
  const { raw_draft: _raw, lines_fingerprint: _fingerprint, ...visible } = quote;
  return { ...visible, approvals: await deps.quotes.getApprovals(draftId) };
}

export async function getAudit(deps: ReviewDeps, draftId: string): Promise<AuditRecord[]> {
  if (!(await deps.quotes.findByDraftId(draftId))) {
    throw new NotFoundError(`quote ${draftId} not found`);
  }
  return deps.quotes.getAudit(draftId);
}

async function requireQuote(deps: ReviewDeps, draftId: string): Promise<QuoteRecord> {
  const quote = await deps.quotes.findByDraftId(draftId);
  if (!quote) throw new NotFoundError(`quote ${draftId} not found`);
  return quote;
}

async function authorize(
  deps: ReviewDeps,
  user: Approver,
  quote: QuoteRecord,
  action: string,
  assignedId: string | null,
): Promise<string | null> {
  const now = deps.clock();
  const approvers = await deps.reporting.getApprovers();
  const allowed =
    assignedId !== null && canActFor(user.approver_id, assignedId, approvers, businessDate(now));
  if (!allowed) {
    await deps.quotes.appendAudit({
      draft_id: quote.draft_id,
      actor_id: user.approver_id,
      action: "access_denied",
      status_before: quote.status,
      status_after: quote.status,
      details: { attempted: action, assigned_to: assignedId },
      at: now,
    });
    throw new ForbiddenError(
      assignedId === null
        ? `nobody is assigned to ${action} quote ${quote.draft_id}`
        : `${user.approver_id} cannot ${action} quote ${quote.draft_id}`,
    );
  }
  return user.approver_id === assignedId ? null : assignedId;
}

export async function decide(
  deps: ReviewDeps,
  user: Approver,
  draftId: string,
  decision: "approved" | "rejected",
  comment: string | null,
): Promise<QuoteRecord> {
  if (decision === "rejected" && !comment?.trim()) {
    throw new InvalidError(["reason is required to reject a quote"]);
  }
  const quote = await requireQuote(deps, draftId);
  const step = quote.status === "pending_specialist" ? "specialist" : "approver";
  if (quote.status !== "pending_specialist" && quote.status !== "pending_approver") {
    throw new ConflictError(`quote ${draftId} is ${quote.status}, not waiting for a decision`);
  }

  const assigned = step === "specialist" ? quote.specialist_id : quote.approver_id;
  const onBehalfOf = await authorize(
    deps,
    user,
    quote,
    `${decision === "approved" ? "approve" : "reject"} as ${step}`,
    assigned,
  );

  const now = deps.clock();
  const newStatus: QuoteStatus =
    decision === "rejected"
      ? "rejected"
      : step === "specialist" && quote.routing_status === "approver_required"
        ? "pending_approver"
        : "approved";
  const approval: ApprovalRow = {
    draft_id: draftId,
    step,
    user_id: user.approver_id,
    on_behalf_of: onBehalfOf,
    decision,
    comment: comment?.trim() || null,
    decided_at: now,
  };
  const snapshot =
    newStatus === "approved"
      ? approvedSnapshot(quote, [...(await deps.quotes.getApprovals(draftId)), approval], now)
      : null;
  const audit: AuditEntry = {
    draft_id: draftId,
    actor_id: user.approver_id,
    action: `${decision === "approved" ? "approved" : "rejected"}_${step}`,
    status_before: quote.status,
    status_after: newStatus,
    details: { on_behalf_of: onBehalfOf, comment: approval.comment },
    at: now,
  };

  const updated = await deps.quotes.transition({
    draft_id: draftId,
    expected_status: quote.status,
    new_status: newStatus,
    approval,
    snapshot,
    audit,
  });
  if (!updated) throw new ConflictError(`quote ${draftId} was already decided by someone else`);
  return updated;
}

function approvedSnapshot(
  quote: QuoteRecord,
  approvals: readonly ApprovalRow[],
  at: Date,
): Record<string, unknown> {
  return {
    draft_id: quote.draft_id,
    rfq_id: quote.rfq_id,
    customer_id: quote.customer_id,
    lines: quote.lines,
    list_total: quote.list_total,
    net_total: quote.net_total,
    effective_discount_pct: quote.effective_discount_pct,
    approvals: approvals.map((a) => ({
      step: a.step,
      user_id: a.user_id,
      on_behalf_of: a.on_behalf_of,
      decided_at: a.decided_at,
    })),
    approved_at: at,
  };
}

export async function markSent(
  deps: ReviewDeps,
  user: Approver,
  draftId: string,
  input: { channel?: unknown; reference?: unknown },
): Promise<QuoteRecord> {
  if (typeof input.channel !== "string" || input.channel.trim() === "") {
    throw new InvalidError(["channel is required"]);
  }
  const quote = await requireQuote(deps, draftId);
  if (quote.status !== "approved") {
    throw new ConflictError(
      `quote ${draftId} is ${quote.status}, only approved quotes can be marked sent`,
    );
  }
  const onBehalfOf = await authorize(deps, user, quote, "mark as sent", quote.specialist_id);
  const now = deps.clock();
  const updated = await deps.quotes.transition({
    draft_id: draftId,
    expected_status: "approved",
    new_status: "sent",
    approval: null,
    snapshot: null,
    audit: {
      draft_id: draftId,
      actor_id: user.approver_id,
      action: "marked_sent",
      status_before: "approved",
      status_after: "sent",
      details: {
        channel: input.channel.trim(),
        reference: typeof input.reference === "string" ? input.reference : null,
        on_behalf_of: onBehalfOf,
      },
      at: now,
    },
  });
  if (!updated) throw new ConflictError(`quote ${draftId} changed while being marked sent`);
  return updated;
}
