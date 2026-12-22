import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { addDays } from "./dates";

type Loan = Doc<"loans">;

/** A tool's approved loans, earliest start first. Approved dates never overlap. */
export async function approvedLoans(ctx: QueryCtx, toolId: Id<"tools">): Promise<Loan[]> {
  const loans = await ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();
  return loans.sort((a, b) => a.startDate.localeCompare(b.startDate));
}

/** Past its end date with the tool still out, as far as anyone has said. */
export function isLate(loan: Loan, today: string): boolean {
  return loan.endDate < today && !loan.awaitingHandover;
}

/** A later booking waits while the tool has not come back from an earlier, late loan. */
export function isWaiting(loan: Loan, approved: Loan[], today: string): boolean {
  return loan.status === "approved" && approved.some((l) => l.startDate < loan.startDate && isLate(l, today));
}

/** Late, and actually with the borrower: a waiting loan is never overdue. */
export function isOverdue(loan: Loan, approved: Loan[], today: string): boolean {
  return loan.status === "approved" && isLate(loan, today) && !isWaiting(loan, approved, today);
}

/** True when this approved loan has the tool out or reserved today. */
export function holdsTool(loan: Loan, today: string): boolean {
  return loan.startDate <= today && (loan.endDate >= today || isLate(loan, today));
}

/** A borrower can drop out until the tool is, or may be, in their hands. */
export function borrowerCanCancel(loan: Loan, approved: Loan[], today: string): boolean {
  if (loan.status === "pending") return true;
  return loan.status === "approved" && (loan.startDate > today || !!loan.awaitingHandover || isWaiting(loan, approved, today));
}

/**
 * "Handed over" only makes sense while this borrower could be the one with the
 * tool: not before it is back, nor once a later booking has started, even if
 * that one is over by now.
 */
export async function canConfirmHandover(ctx: QueryCtx, loan: Loan, approved: Loan[], today: string): Promise<boolean> {
  if (loan.status !== "approved" || !loan.awaitingHandover || isWaiting(loan, approved, today)) return false;
  if (approved.some((l) => l.startDate > loan.startDate && l.startDate <= today && !l.awaitingHandover)) return false;
  const laterAndOver = await ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) => q.eq("toolId", loan.toolId).eq("status", "returned"))
    .filter((q) => q.gt(q.field("startDate"), loan.startDate))
    .first();
  return laterAndOver === null;
}

/**
 * Bookings that had begun while they waited for `released`, and no longer do.
 * Only the lender knows whether those borrowers ever got the tool.
 */
export function heldUpBy(released: Loan, approved: Loan[], today: string): Loan[] {
  const waited = approved.filter((l) => l.startDate <= today && isWaiting(l, approved, today));
  const heldUp: Loan[] = [];
  for (const loan of waited) {
    // A booking already found to be held up does not keep the next one waiting.
    const ahead = approved.filter((l) => l._id !== released._id && !heldUp.includes(l));
    if (!isWaiting(loan, ahead, today)) heldUp.push(loan);
  }
  return heldUp;
}

/** The first day nobody has booked. A late tool is not expected back today. */
export function firstFreeDay(approved: Loan[], today: string): string {
  let day = approved.some((l) => isLate(l, today)) ? addDays(today, 1) : today;
  for (const loan of approved) {
    if (loan.startDate <= day && day <= loan.endDate) day = addDays(loan.endDate, 1);
  }
  return day;
}
