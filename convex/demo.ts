import { ConvexError } from "convex/values";
import { internalMutation } from "./_generated/server";
import { approvedLoans } from "./lib/availability";
import { addDays, todayIso } from "./lib/dates";

/**
 * For trying the overdue reminder without waiting for a day to pass. Internal,
 * so it can only be run from the command line.
 */
export const makeNewestLoanOverdue = internalMutation({
  args: {},
  handler: async (ctx) => {
    const today = todayIso();
    for await (const loan of ctx.db.query("loans").withIndex("by_status", (q) => q.eq("status", "approved")).order("desc")) {
      // Moving one of several bookings would change what the others mean.
      if (loan.awaitingHandover || (await approvedLoans(ctx, loan.toolId)).length > 1) continue;
      await ctx.db.patch(loan._id, { startDate: addDays(today, -4), endDate: addDays(today, -2) });
      return `"${loan.toolName}" is now two days overdue.`;
    }
    throw new ConvexError("Approve a request first, for a tool with no other bookings.");
  },
});
