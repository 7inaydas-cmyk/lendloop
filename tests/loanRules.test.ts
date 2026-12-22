import { describe, expect, it } from "vitest";
import type { Doc } from "../convex/_generated/dataModel";
import { allowed, firstFreeDay, loanState, refusalToBook } from "../convex/lib/loanRules";
import { day } from "./helpers";

type Loan = Doc<"loans">;
let id = 0;

function loan(status: Loan["status"], from: number, to: number, awaitingHandover?: boolean): Loan {
  return { _id: `loan${id++}`, status, startDate: day(from), endDate: day(to), awaitingHandover } as unknown as Loan;
}

/** `others` are the tool's other loans; `mine` is the one being asked about. */
function bookings(mine: Loan, ...others: Loan[]) {
  const all = [mine, ...others].sort((a, b) => a.startDate.localeCompare(b.startDate));
  return { today: day(0), approved: all.filter((l) => l.status === "approved"), returned: all.filter((l) => l.status === "returned") };
}

describe("what each side can do with a loan", () => {
  const late = () => loan("approved", -9, -7);
  const cases: [string, Loan, Loan[], string, string[], string[]][] = [
    // case, the loan, other loans on the tool, its state, lender can, borrower can
    ["asked for", loan("pending", 1, 2), [], "pending", ["approve", "decline"], ["cancel"]],
    ["asked for, but the dates have gone to someone else", loan("pending", 1, 2), [loan("approved", 2, 3)], "pending", ["decline"], ["cancel"]],
    ["asked for, but the start date has passed", loan("pending", -1, 2), [], "pending", ["decline"], ["cancel"]],
    ["asked for, while the tool is late from an earlier loan", loan("pending", 1, 2), [late()], "pending", ["decline"], ["cancel"]],
    ["approved for later", loan("approved", 1, 2), [], "booked", ["cancel"], ["cancel"]],
    ["within its dates", loan("approved", -1, 0), [], "out", ["markReturned", "cancel"], []],
    ["past its end date", loan("approved", -3, -1), [], "overdue", ["markReturned", "cancel"], []],
    ["begun, but the tool is late from an earlier loan", loan("approved", -3, -1), [late()], "waiting", ["cancel"], ["cancel"]],
    ["begun before the tool came back", loan("approved", -3, -1, true), [], "handover", ["markReturned", "confirmHandover", "cancel"], ["cancel"]],
    ["the same, once a later loan has started", loan("approved", -3, -1, true), [loan("approved", 0, 1)], "handover", ["markReturned", "cancel"], ["cancel"]],
    ["the same, once a later loan is over", loan("approved", -3, -1, true), [loan("returned", 0, 1)], "handover", ["markReturned", "cancel"], ["cancel"]],
    ["declined", loan("declined", 1, 2), [], "declined", [], []],
    ["cancelled", loan("cancelled", 1, 2), [], "cancelled", [], []],
    ["returned", loan("returned", -3, -1), [], "returned", [], []],
  ];

  it.each(cases)("%s", (_, mine, others, state, lender, borrower) => {
    const b = bookings(mine, ...others);
    const list = (side: "lender" | "borrower" | null) => Object.entries(allowed(mine, side, b)).filter(([, ok]) => ok).map(([action]) => action);
    expect(loanState(mine, b)).toBe(state);
    expect(list("lender")).toEqual(lender);
    expect(list("borrower")).toEqual(borrower);
    expect(list(null)).toEqual([]); // the admin's list only looks on
  });
});

it("suggests the first day a request would be accepted for, whatever is booked", () => {
  for (let a = -4; a <= 3; a++) for (let aDays = 0; aDays <= 2; aDays++) for (let gap = 1; gap <= 3; gap++) for (let bDays = 0; bDays <= 2; bDays++) {
    const first = loan("approved", a, a + aDays);
    const b = bookings(first, loan("approved", a + aDays + gap, a + aDays + gap + bDays));
    const refused = (d: string) => refusalToBook("request", { startDate: d, endDate: d }, b) !== null;
    const suggested = firstFreeDay(b);
    expect(refused(suggested)).toBe(false);
    for (let d = 0; day(d) < suggested; d++) expect(refused(day(d))).toBe(true);
  }
});
