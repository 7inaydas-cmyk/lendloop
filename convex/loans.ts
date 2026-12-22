import type { FilterBuilder } from "convex/server";
import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { getCurrentUser, requireAdmin, requireUser } from "./lib/auth";
import { approvedLoans, borrowerCanCancel, canConfirmHandover, heldUpBy, isLate, isOverdue, isWaiting } from "./lib/availability";
import { rangesOverlap, todayIso, validateRange } from "./lib/dates";
import { dayArg } from "./lib/dayArg";
import { HISTORY_LIMIT, MAX_OPEN_REQUESTS } from "./lib/constants";
import { notify } from "./lib/notify";

const OPEN_STATUSES = ["pending", "approved"] as const;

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
    const booked = await approvedLoans(ctx, toolId);
    // An overdue tool could come back any day, but it is certainly not back today.
    if (startDate <= todayIso() && booked.some((l) => isLate(l, todayIso()))) {
      throw new ConvexError("That tool is overdue and has not been returned yet. Choose a later start date.");
    }
    if (booked.some((l) => rangesOverlap(l.startDate, l.endDate, startDate, endDate))) {
      throw new ConvexError("That tool is already booked for some of those dates.");
    }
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
    if (loan.status !== "pending") throw new ConvexError("Only pending requests can be answered.");
    if (decision === "approve") {
      if (loan.startDate < todayIso()) throw new ConvexError("The requested start date has already passed. Decline it instead.");
      const booked = await approvedLoans(ctx, loan.toolId);
      if (booked.some((l) => isLate(l, todayIso()))) {
        throw new ConvexError("This tool is overdue. Mark that loan returned before approving another request.");
      }
      if (booked.some((l) => rangesOverlap(l.startDate, l.endDate, loan.startDate, loan.endDate))) {
        throw new ConvexError("Another approved loan already covers some of these dates.");
      }
      await ctx.db.patch(loanId, { status: "approved" });
      await notify(ctx, loanId, "request_approved");
    } else {
      await ctx.db.patch(loanId, { status: "declined" });
      await notify(ctx, loanId, "request_declined");
    }
  },
});

const NOT_BACK = "The tool has not come back from an earlier loan. Mark that one returned first.";

/** Ends an approved loan, and flags the bookings it had held up past their start. */
async function close(ctx: MutationCtx, loan: Doc<"loans">, status: "returned" | "cancelled") {
  const heldUp = heldUpBy(loan, await approvedLoans(ctx, loan.toolId), todayIso());
  await ctx.db.patch(loan._id, { status, awaitingHandover: undefined });
  for (const booking of heldUp) await ctx.db.patch(booking._id, { awaitingHandover: true });
}

export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const loan = await loadOwnedLoan(ctx, loanId);
    if (loan.status !== "approved") throw new ConvexError("Only approved loans can be marked returned.");
    if (loan.startDate > todayIso()) {
      throw new ConvexError("This loan has not started yet. Cancel the booking if it will not go ahead.");
    }
    if (isWaiting(loan, await approvedLoans(ctx, loan.toolId), todayIso())) throw new ConvexError(NOT_BACK);
    await close(ctx, loan, "returned");
    await notify(ctx, loanId, "loan_returned");
  },
});

/** The tool came back late, and the lender says this borrower has it now. */
export const confirmHandover = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const loan = await loadOwnedLoan(ctx, loanId);
    if (loan.status !== "approved" || !loan.awaitingHandover) throw new ConvexError("This booking is not waiting for a handover.");
    const approved = await approvedLoans(ctx, loan.toolId);
    if (isWaiting(loan, approved, todayIso())) throw new ConvexError(NOT_BACK);
    if (!(await canConfirmHandover(ctx, loan, approved, todayIso()))) {
      throw new ConvexError("A later booking has started since. Mark this one returned, or cancel it.");
    }
    await ctx.db.patch(loanId, { awaitingHandover: undefined });
  },
});

/**
 * The borrower can withdraw a pending request, or a booking until the tool may
 * be with them. The lender can cancel a booking that was not handed over.
 */
export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const me = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan || (loan.borrowerId !== me._id && loan.ownerId !== me._id)) throw new ConvexError("Request not found.");
    if (loan.status !== "pending" && loan.status !== "approved") {
      throw new ConvexError("This request is closed and cannot be cancelled.");
    }
    const byBorrower = loan.borrowerId === me._id;
    if (byBorrower && !borrowerCanCancel(loan, await approvedLoans(ctx, loan.toolId), todayIso())) {
      throw new ConvexError("You can only cancel a booking before its start date. Ask the lender to cancel it.");
    }
    if (!byBorrower && loan.status === "pending") throw new ConvexError("Decline a pending request instead.");
    await close(ctx, loan, "cancelled");
    await notify(ctx, loanId, byBorrower ? "request_withdrawn" : "loan_cancelled");
  },
});

/** The event queued last decides, through its latest attempt. */
function newestNotificationStatus(attempts: Doc<"automationEvents">[]) {
  const queued = (e: Doc<"automationEvents">) => e.queuedAt ?? e._creationTime;
  const sorted = [...attempts].sort((a, b) => queued(a) - queued(b) || a._creationTime - b._creationTime);
  return sorted[sorted.length - 1]?.status ?? null;
}

async function view(ctx: QueryCtx, loan: Doc<"loans">, now: number) {
  const events = (kind: "notification" | "reminder") =>
    ctx.db.query("automationEvents").withIndex("by_loan_kind", (q) => q.eq("loanId", loan._id).eq("kind", kind)).order("desc");
  const [approved, owner, borrower, notifications, reminders] = await Promise.all([
    loan.status === "approved" ? approvedLoans(ctx, loan.toolId) : [],
    ctx.db.get(loan.ownerId),
    ctx.db.get(loan.borrowerId),
    events("notification").collect(), // at most four attempts per status change
    events("reminder").take(20),
  ]);
  const lastReminder = reminders.find((e) => e.status === "sent");
  const today = todayIso(now);
  return {
    id: loan._id,
    toolName: loan.toolName,
    startDate: loan.startDate,
    endDate: loan.endDate,
    status: loan.status,
    started: loan.startDate <= today,
    overdue: isOverdue(loan, approved, today),
    waiting: isWaiting(loan, approved, today),
    awaitingHandover: loan.status === "approved" && !!loan.awaitingHandover,
    canConfirmHandover: await canConfirmHandover(ctx, loan, approved, today),
    borrowerCanCancel: borrowerCanCancel(loan, approved, today),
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
async function present(ctx: QueryCtx, open: Doc<"loans">[], history: Doc<"loans">[]) {
  const loans = [...open.sort((a, b) => b._creationTime - a._creationTime), ...history];
  return await Promise.all(loans.map((l) => view(ctx, l, Date.now())));
}

export const listMine = query({
  args: dayArg,
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const history = ctx.db.query("loans").withIndex("by_borrower", (q) => q.eq("borrowerId", me._id)).order("desc").filter(isClosed);
    return await present(ctx, await openLoansOfBorrower(ctx, me._id), await history.take(HISTORY_LIMIT));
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
    return await present(ctx, open.flat(), await history.take(HISTORY_LIMIT));
  },
});

export const listAll = query({
  args: dayArg,
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const open = await Promise.all(
      OPEN_STATUSES.map((status) => ctx.db.query("loans").withIndex("by_status", (q) => q.eq("status", status)).collect()),
    );
    return await present(ctx, open.flat(), await ctx.db.query("loans").order("desc").filter(isClosed).take(HISTORY_LIMIT));
  },
});
