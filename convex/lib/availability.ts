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

/** The approved loan that currently has the tool out (including overdue ones). */
export async function currentLoan(
  ctx: QueryCtx,
  toolId: Id<"tools">,
  today: string,
): Promise<Doc<"loans"> | null> {
  const loans = await approvedLoans(ctx, toolId);
  return loans.find((l) => l.startDate <= today) ?? null;
}
