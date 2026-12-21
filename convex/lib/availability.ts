import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

/** The approved loan that currently has the tool out (including overdue ones). */
export async function currentLoan(
  ctx: QueryCtx,
  toolId: Id<"tools">,
  today: string,
): Promise<Doc<"loans"> | null> {
  const loans = await ctx.db
    .query("loans")
    .withIndex("by_tool", (q) => q.eq("toolId", toolId))
    .collect();
  return loans.find((l) => l.status === "approved" && l.startDate <= today) ?? null;
}
