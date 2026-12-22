import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

/** A tool's approved loans, earliest start first. Approved dates never overlap. */
export async function approvedLoans(ctx: QueryCtx, toolId: Id<"tools">): Promise<Doc<"loans">[]> {
  const loans = await ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();
  return loans.sort((a, b) => a.startDate.localeCompare(b.startDate));
}

/**
 * A later booking is waiting while the tool has not come back from an earlier
 * loan that is past its end date. Its borrower may never have had the tool.
 */
export function isWaiting(loan: Doc<"loans">, approved: Doc<"loans">[], today: string): boolean {
  return loan.status === "approved" && approved.some((l) => l.startDate < loan.startDate && l.endDate < today);
}

/** Past its end date and actually with the borrower: a waiting loan is never overdue. */
export function isOverdue(loan: Doc<"loans">, approved: Doc<"loans">[], today: string): boolean {
  return loan.status === "approved" && loan.endDate < today && !isWaiting(loan, approved, today);
}

/** The approved loan that currently has the tool out (including overdue ones). */
export async function currentLoan(
  ctx: QueryCtx,
  toolId: Id<"tools">,
  today: string,
): Promise<Doc<"loans"> | null> {
  const loans = await approvedLoans(ctx, toolId);
  return loans.find((l) => l.startDate <= today) ?? null;
}
