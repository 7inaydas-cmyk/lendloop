import type { FilterBuilder } from "convex/server";
import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { getCurrentUser, requireAdmin, requireUser } from "./lib/auth";
import { rangesOverlap, todayIso, validateRange } from "./lib/dates";
import { dayArg } from "./lib/dayArg";
import { HISTORY_LIMIT, MAX_OPEN_REQUESTS } from "./lib/constants";
import { allowed, bookingsOf, heldUpBy, loanState, refusal, refusalToBook } from "./lib/loanRules";
import type { Bookings, Side } from "./lib/loanRules";
import { notify } from "./lib/notify";

const OPEN_STATUSES = ["pending", "approved"] as const;

function stopIf(reason: string | null) {
  if (reason) throw new ConvexError(reason);
}

async function openLoansOfBorrower(ctx: QueryCtx, borrowerId: Id<"users">) {
  const lists = await Promise.all(
    OPEN_STATUSES.map((status) =>
      ctx.db.query("loans").withIndex("by_borrower_status", (q) => q.eq("borrowerId", borrowerId).eq("status", status)).collect(),
    ),
  );
  return lists.flat();
}

export const request = mutation({
  args: { toolId: v.id("tools"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, { toolId, startDate, endDate }) => {
    const me = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool) throw new ConvexError("Listing not found.");
    if (tool.ownerId === me._id) throw new ConvexError("You cannot borrow your own tool.");
    validateRange(startDate, endDate, todayIso());
    stopIf(refusalToBook("request", { startDate, endDate }, await bookingsOf(ctx, toolId)));
    const mine = await openLoansOfBorrower(ctx, me._id);
    if (mine.some((l) => l.toolId === toolId && l.status === "pending" && rangesOverlap(l.startDate, l.endDate, startDate, endDate))) {
      throw new ConvexError("You already have a pending request for those dates.");
    }
    if (mine.length >= MAX_OPEN_REQUESTS) {
      throw new ConvexError(
        `You already have ${MAX_OPEN_REQUESTS} open requests and loans. Cancel one, or wait until one is closed, before asking again.`,
      );
    }
    const loanId = await ctx.db.insert("loans", {
      toolId,
      toolName: tool.name,
      ownerId: tool.ownerId,
      borrowerId: me._id,
      startDate,
      endDate,
      status: "pending",
    });
    await notify(ctx, loanId, "request_created");
    return loanId;
  },
});

async function loadOwnedLoan(ctx: MutationCtx, loanId: Id<"loans">) {
  const me = await requireUser(ctx);
  const loan = await ctx.db.get(loanId);
  // Same message for "missing" and "not yours", so ids cannot be probed.
  if (!loan || loan.ownerId !== me._id) throw new ConvexError("Request not found.");
  return loan;
}

export const respond = mutation({
  args: { loanId: v.id("loans"), decision: v.union(v.literal("approve"), v.literal("decline")) },
  handler: async (ctx, { loanId, decision }) => {
    const loan = await loadOwnedLoan(ctx, loanId);
    stopIf(refusal(decision, loan, "lender", await bookingsOf(ctx, loan.toolId)));
    if (decision === "approve") {
      await ctx.db.patch(loanId, { status: "approved" });
      await notify(ctx, loanId, "request_approved");
    } else {
      await ctx.db.patch(loanId, { status: "declined" });
      await notify(ctx, loanId, "request_declined");
    }
  },
});

/** Ends a loan, and flags the bookings it had held up past their start. */
async function close(ctx: MutationCtx, loan: Doc<"loans">, status: "returned" | "cancelled", bookings: Bookings) {
  await ctx.db.patch(loan._id, { status, awaitingHandover: undefined });
  for (const booking of heldUpBy(loan, bookings)) await ctx.db.patch(booking._id, { awaitingHandover: true });
}

export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const loan = await loadOwnedLoan(ctx, loanId);
    const bookings = await bookingsOf(ctx, loan.toolId);
    stopIf(refusal("markReturned", loan, "lender", bookings));
    await close(ctx, loan, "returned", bookings);
    await notify(ctx, loanId, "loan_returned");
  },
});

/** The tool came back late, and the lender says this borrower has it now. */
export const confirmHandover = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const loan = await loadOwnedLoan(ctx, loanId);
    stopIf(refusal("confirmHandover", loan, "lender", await bookingsOf(ctx, loan.toolId)));
    await ctx.db.patch(loanId, { awaitingHandover: undefined });
  },
});

/** Either side can call a loan off, each within their own limits. */
export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const me = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan || (loan.borrowerId !== me._id && loan.ownerId !== me._id)) throw new ConvexError("Request not found.");
    const side = loan.borrowerId === me._id ? "borrower" : "lender";
    const bookings = await bookingsOf(ctx, loan.toolId);
    stopIf(refusal("cancel", loan, side, bookings));
    await close(ctx, loan, "cancelled", bookings);
    await notify(ctx, loanId, side === "borrower" ? "request_withdrawn" : "loan_cancelled");
  },
});

/** The event queued last decides, through its latest attempt. */
function newestNotificationStatus(attempts: Doc<"automationEvents">[]) {
  const queued = (e: Doc<"automationEvents">) => e.queuedAt ?? e._creationTime;
  const sorted = [...attempts].sort((a, b) => queued(a) - queued(b) || a._creationTime - b._creationTime);
  return sorted[sorted.length - 1]?.status ?? null;
}

async function view(ctx: QueryCtx, loan: Doc<"loans">, side: Side | null) {
  const events = (kind: "notification" | "reminder") =>
    ctx.db.query("automationEvents").withIndex("by_loan_kind", (q) => q.eq("loanId", loan._id).eq("kind", kind)).order("desc");
  const [bookings, owner, borrower, notifications, reminders] = await Promise.all([
    // A closed loan no longer depends on the tool's other bookings.
    loan.status === "approved" || loan.status === "pending" ? bookingsOf(ctx, loan.toolId) : { today: todayIso(), approved: [], returned: [] },
    ctx.db.get(loan.ownerId),
    ctx.db.get(loan.borrowerId),
    events("notification").collect(), // at most four attempts per status change
    events("reminder").take(20),
  ]);
  const lastReminder = reminders.find((e) => e.status === "sent");
  return {
    id: loan._id,
    toolName: loan.toolName,
    startDate: loan.startDate,
    endDate: loan.endDate,
    status: loan.status,
    state: loanState(loan, bookings),
    can: allowed(loan, side, bookings),
    whyNotApprove: loan.status === "pending" && side === "lender" ? refusal("approve", loan, side, bookings) : null,
    lenderName: owner?.name ?? "A neighbour",
    lenderTrusted: owner?.trustedLender ?? false,
    borrowerName: borrower?.name ?? "A neighbour",
    lastReminderAt: lastReminder?.sentAt ?? lastReminder?._creationTime ?? null,
    reminderFailed: reminders[0]?.status === "failed",
    notificationStatus: newestNotificationStatus(notifications),
  };
}

const isClosed = (q: FilterBuilder<DataModel["loans"]>) =>
  q.and(q.neq(q.field("status"), "pending"), q.neq(q.field("status"), "approved"));

/** Every open loan, then the recent closed ones; each newest first. */
async function present(ctx: QueryCtx, side: Side | null, open: Doc<"loans">[], history: Doc<"loans">[]) {
  const loans = [...open.sort((a, b) => b._creationTime - a._creationTime), ...history];
  return await Promise.all(loans.map((l) => view(ctx, l, side)));
}

export const listMine = query({
  args: dayArg,
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const history = ctx.db.query("loans").withIndex("by_borrower", (q) => q.eq("borrowerId", me._id)).order("desc").filter(isClosed);
    return await present(ctx, "borrower", await openLoansOfBorrower(ctx, me._id), await history.take(HISTORY_LIMIT));
  },
});

export const listIncoming = query({
  args: dayArg,
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const open = await Promise.all(
      OPEN_STATUSES.map((status) =>
        ctx.db.query("loans").withIndex("by_owner_status", (q) => q.eq("ownerId", me._id).eq("status", status)).collect(),
      ),
    );
    const history = ctx.db.query("loans").withIndex("by_owner", (q) => q.eq("ownerId", me._id)).order("desc").filter(isClosed);
    return await present(ctx, "lender", open.flat(), await history.take(HISTORY_LIMIT));
  },
});

export const listAll = query({
  args: dayArg,
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const open = await Promise.all(
      OPEN_STATUSES.map((status) => ctx.db.query("loans").withIndex("by_status", (q) => q.eq("status", status)).collect()),
    );
    return await present(ctx, null, open.flat(), await ctx.db.query("loans").order("desc").filter(isClosed).take(HISTORY_LIMIT));
  },
});
