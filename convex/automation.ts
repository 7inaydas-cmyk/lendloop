import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { requireAdmin } from "./lib/auth";
import { approvedLoans, isOverdue } from "./lib/availability";
import { daysBetween, todayIso } from "./lib/dates";

/**
 * Overdue loans (see isOverdue) that have not been reminded today
 * (UTC). Only what the reminder needs. Convex issues the idempotency key, so
 * both sides always agree on which day a reminder belongs to.
 */
export const overdueLoans = internalQuery({
  args: {},
  handler: async (ctx) => {
    const today = todayIso();
    const approved = await ctx.db.query("loans").withIndex("by_status", (q) => q.eq("status", "approved")).collect();
    const result = [];
    for (const loan of approved) {
      if (loan.endDate >= today || !isOverdue(loan, await approvedLoans(ctx, loan.toolId), today)) continue;
      const idempotencyKey = `${loan._id}:${today}`;
      const earlier = await ctx.db.query("automationEvents").withIndex("by_key", (q) => q.eq("idempotencyKey", idempotencyKey)).first();
      if (earlier?.status === "sent") continue;
      const borrower = await ctx.db.get(loan.borrowerId);
      result.push({
        loanId: loan._id as string,
        toolName: loan.toolName,
        borrowerEmail: borrower?.email ?? null, // n8n reports these as failed
        endDate: loan.endDate,
        daysOverdue: daysBetween(loan.endDate, today),
        idempotencyKey,
      });
    }
    return result;
  },
});

/**
 * Write-back for reminders. Idempotent: the key is looked up on an index and a
 * repeat is acknowledged but changes nothing, so n8n retries are harmless. The
 * one exception: a success replaces an earlier failure.
 */
export const recordReminder = internalMutation({
  args: {
    idempotencyKey: v.string(),
    loanId: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed")),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db.query("automationEvents").withIndex("by_key", (q) => q.eq("idempotencyKey", args.idempotencyKey)).first();
    if (existing) {
      if (existing.status !== "failed" || args.status !== "sent") return { duplicate: true as const };
      await ctx.db.patch(existing._id, { status: "sent", sentAt: Date.now(), detail: args.detail?.slice(0, 300) });
      return { duplicate: false as const };
    }
    const loanId = ctx.db.normalizeId("loans", args.loanId);
    if (!loanId || !(await ctx.db.get(loanId))) throw new ConvexError("Unknown loan.");
    await ctx.db.insert("automationEvents", {
      kind: "reminder",
      status: args.status,
      loanId,
      idempotencyKey: args.idempotencyKey,
      detail: args.detail?.slice(0, 300),
    });
    return { duplicate: false as const };
  },
});

export const recordWorkflowFailure = internalMutation({
  args: { idempotencyKey: v.string(), detail: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db.query("automationEvents").withIndex("by_key", (q) => q.eq("idempotencyKey", args.idempotencyKey)).first();
    if (existing) return { duplicate: true as const };
    await ctx.db.insert("automationEvents", {
      kind: "workflow_failure",
      status: "failed",
      idempotencyKey: args.idempotencyKey,
      detail: args.detail.slice(0, 500),
    });
    return { duplicate: false as const };
  },
});

/** Outcome of an outbound notification attempt (Convex to n8n). */
export const logNotification = internalMutation({
  args: {
    idempotencyKey: v.string(),
    loanId: v.id("loans"),
    event: v.optional(v.string()),
    status: v.string(),
    attempt: v.number(),
    detail: v.optional(v.string()),
    queuedAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db.query("automationEvents").withIndex("by_key", (q) => q.eq("idempotencyKey", args.idempotencyKey)).first();
    if (existing) return;
    await ctx.db.insert("automationEvents", { kind: "notification", ...args, detail: args.detail?.slice(0, 300) });
  },
});

/** Admin only: the latest automation activity, including failures. */
export const recentEvents = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const events = await ctx.db.query("automationEvents").order("desc").take(30);
    return Promise.all(events.map(async (e) => ({
      id: e._id,
      kind: e.kind,
      event: e.event ?? null,
      attempt: e.attempt ?? null,
      toolName: e.loanId ? ((await ctx.db.get(e.loanId))?.toolName ?? null) : null,
      status: e.status,
      detail: e.detail ?? null,
      at: e._creationTime,
    })));
  },
});
