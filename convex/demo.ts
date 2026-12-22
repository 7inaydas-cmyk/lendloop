import { ConvexError } from "convex/values";
import { internalMutation } from "./_generated/server";
import { addDays, todayIso } from "./lib/dates";

/**
 * For trying the overdue reminder without waiting for a day to pass. Internal,
 * so it can only be run from the command line.
 */
export const makeNewestLoanOverdue = internalMutation({
  args: {},
  handler: async (ctx) => {
    const loan = await ctx.db.query("loans").withIndex("by_status", (q) => q.eq("status", "approved")).order("desc").first();
    if (!loan) throw new ConvexError("Approve a request first.");
    const today = todayIso();
    await ctx.db.patch(loan._id, { startDate: addDays(today, -4), endDate: addDays(today, -2) });
    return `"${loan.toolName}" is now two days overdue.`;
  },
});
