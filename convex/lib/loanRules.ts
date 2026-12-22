import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { addDays, rangesOverlap, todayIso } from "./dates";

/**
 * The lending rules, all of them. Mutations refuse from here and the screens
 * show buttons from here, so the two cannot disagree. Who may see or touch a
 * loan at all is decided in loans.ts and tools.ts.
 */

type Loan = Doc<"loans">;

/** What the rules need to know about one tool. */
export type Bookings = {
  today: string;
  approved: Loan[]; // earliest start first; approved dates never overlap
  returned: Loan[]; // loaded only when a handover is unsettled
};

/**
 * An approved loan is in one of five states, any other loan in its status:
 *   booked    has not started
 *   out       within its dates, with the borrower
 *   overdue   past its end date and not returned
 *   waiting   the tool has not come back from an earlier, late loan
 *   handover  the tool came back after this booking had begun, and only the
 *             lender knows whether this borrower got it
 */
export type LoanState = Exclude<Loan["status"], "approved"> | "booked" | "out" | "overdue" | "waiting" | "handover";

export type Action = "approve" | "decline" | "markReturned" | "confirmHandover" | "cancel";
export type Side = "lender" | "borrower";

export async function bookingsOf(ctx: QueryCtx, toolId: Id<"tools">): Promise<Bookings> {
  const withStatus = (status: Loan["status"]) =>
    ctx.db.query("loans").withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", status)).collect();
  const approved = (await withStatus("approved")).sort((a, b) => a.startDate.localeCompare(b.startDate));
  const returned = approved.some((l) => l.awaitingHandover) ? await withStatus("returned") : [];
  return { today: todayIso(), approved, returned };
}

/** Past its end date with the tool still out, as far as anyone has said. */
function isLate(loan: Loan, today: string): boolean {
  return loan.endDate < today && !loan.awaitingHandover;
}

export function loanState(loan: Loan, { today, approved }: Bookings): LoanState {
  if (loan.status !== "approved") return loan.status;
  if (approved.some((l) => l.startDate < loan.startDate && isLate(l, today))) return "waiting";
  if (loan.awaitingHandover) return "handover";
  if (loan.startDate > today) return "booked";
  return loan.endDate < today ? "overdue" : "out";
}

/** Why this side cannot take this action today, or null if they can. */
export function refusal(action: Action, loan: Loan, side: Side, bookings: Bookings): string | null {
  if (side === "borrower" && action !== "cancel") return "Only the lender can do that.";
  const { today, approved, returned } = bookings;
  const state = loanState(loan, bookings);
  const notBack = "The tool has not come back from an earlier loan. Mark that one returned first.";
  switch (action) {
    case "approve":
    case "decline":
      if (state !== "pending") return "Only pending requests can be answered.";
      return action === "approve" ? refusalToBook("approve", loan, bookings) : null;

    case "markReturned":
      if (loan.status !== "approved") return "Only approved loans can be marked returned.";
      if (loan.startDate > today) return "This loan has not started yet. Cancel the booking if it will not go ahead.";
      return state === "waiting" ? notBack : null;

    case "confirmHandover": {
      if (loan.status !== "approved" || !loan.awaitingHandover) return "This booking is not waiting for a handover.";
      if (state === "waiting") return notBack;
      // Someone else has had the tool since, even if that loan is over by now.
      const since = [...approved.filter((l) => l.startDate <= today && !l.awaitingHandover), ...returned];
      return since.some((l) => l.startDate > loan.startDate)
        ? "A later booking has started since. Mark this one returned, or cancel it."
        : null;
    }

    case "cancel":
      if (loan.status !== "pending" && loan.status !== "approved") return "This request is closed and cannot be cancelled.";
      if (side === "lender") return state === "pending" ? "Decline a pending request instead." : null;
      // A borrower can drop out until the tool is, or may be, in their hands.
      return state === "out" || state === "overdue"
        ? "You can only cancel a booking before its start date. Ask the lender to cancel it."
        : null;
  }
}

/** What this side can do with the loan today: the buttons to show. Null is an onlooker. */
export function allowed(loan: Loan, side: Side | null, bookings: Bookings): Record<Action, boolean> {
  const can = (action: Action) => side !== null && refusal(action, loan, side, bookings) === null;
  return {
    approve: can("approve"),
    decline: can("decline"),
    markReturned: can("markReturned"),
    confirmHandover: can("confirmHandover"),
    cancel: can("cancel"),
  };
}

/**
 * Why these dates cannot be booked, or null if they can. A late tool could come
 * back any day, so asking for a later date is fine. Approving has to wait.
 */
export function refusalToBook(
  step: "request" | "approve",
  { startDate, endDate }: { startDate: string; endDate: string },
  { today, approved }: Bookings,
): string | null {
  const late = approved.some((l) => isLate(l, today));
  const taken = approved.some((l) => rangesOverlap(l.startDate, l.endDate, startDate, endDate));
  if (step === "request") {
    if (late && startDate <= today) return "That tool is overdue and has not been returned yet. Choose a later start date.";
    return taken ? "That tool is already booked for some of those dates." : null;
  }
  if (startDate < today) return "The requested start date has already passed. Decline it instead.";
  if (late) return "This tool is overdue. Mark that loan returned before approving another request.";
  return taken ? "Another approved loan already covers some of these dates." : null;
}

/** The first day a request would be accepted for. */
export function firstFreeDay({ today, approved }: Bookings): string {
  let day = approved.some((l) => isLate(l, today)) ? addDays(today, 1) : today;
  for (const loan of approved) {
    if (loan.startDate <= day && day <= loan.endDate) day = addDays(loan.endDate, 1);
  }
  return day;
}

/** True when this approved loan has the tool out or reserved today. */
export function holdsTool(loan: Loan, today: string): boolean {
  return loan.startDate <= today && (loan.endDate >= today || isLate(loan, today));
}

/** The loan that has the tool out or reserved today, if any. */
export function loanOut({ today, approved }: Bookings): Loan | null {
  return approved.find((l) => holdsTool(l, today)) ?? null;
}

/** This borrower has the tool, or may have it: the lender has not said. */
export function mayHaveTool(loan: Loan, bookings: Bookings): boolean {
  return loan._id === loanOut(bookings)?._id || !!loan.awaitingHandover;
}

/** Bookings that had begun while they waited for `closing`, and no longer do. */
export function heldUpBy(closing: Loan, { today, approved, returned }: Bookings): Loan[] {
  const heldUp: Loan[] = [];
  for (const loan of approved) {
    if (loan.startDate > today || loanState(loan, { today, approved, returned }) !== "waiting") continue;
    // A booking already found to be held up does not keep the next one waiting.
    const ahead = approved.filter((l) => l._id !== closing._id && !heldUp.includes(l));
    if (loanState(loan, { today, approved: ahead, returned }) !== "waiting") heldUp.push(loan);
  }
  return heldUp;
}
