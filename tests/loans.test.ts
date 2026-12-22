import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { rangesOverlap, validateRange } from "../convex/lib/dates";
import { day, people, setup, toolInput } from "./helpers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("validateRange", () => {
  const today = "2026-12-21";
  it("accepts a normal range and a single day", () => {
    expect(() => validateRange("2026-12-22", "2026-12-25", today)).not.toThrow();
    expect(() => validateRange(today, today, today)).not.toThrow();
  });
  it("rejects bad formats, impossible days, past starts, reversed and over-long ranges", () => {
    expect(() => validateRange("22/12/2026", "2026-12-25", today)).toThrow(/YYYY-MM-DD/);
    expect(() => validateRange("2027-02-31", "2027-03-02", today)).toThrow(/real days/);
    expect(() => validateRange("2026-12-20", "2026-12-25", today)).toThrow(/past/);
    expect(() => validateRange("2026-12-25", "2026-12-24", today)).toThrow(/before/);
    expect(() => validateRange("2026-12-22", "2027-03-30", today)).toThrow(/at most/);
  });
  it("treats ranges as inclusive when checking overlap", () => {
    expect(rangesOverlap("2026-01-01", "2026-01-05", "2026-01-05", "2026-01-09")).toBe(true);
    expect(rangesOverlap("2026-01-01", "2026-01-05", "2026-01-06", "2026-01-09")).toBe(false);
  });
});

describe("requesting a loan", () => {
  async function scene() {
    const s = setup();
    const [alice, bob, carol] = await people(s, "alice", "bob", "carol");
    const toolId = await alice.mutation(api.tools.create, toolInput);
    return { ...s, alice, bob, carol, toolId };
  }

  it("rejects invalid dates", async () => {
    const { bob, toolId } = await scene();
    await expect(bob.mutation(api.loans.request, { toolId, startDate: day(-1), endDate: day(2) })).rejects.toThrow(/past/);
    await expect(bob.mutation(api.loans.request, { toolId, startDate: day(3), endDate: day(2) })).rejects.toThrow(/before/);
    await expect(bob.mutation(api.loans.request, { toolId, startDate: "soon", endDate: "later" })).rejects.toThrow();
  });

  it("blocks borrowing your own tool", async () => {
    const { alice, toolId } = await scene();
    await expect(alice.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) })).rejects.toThrow(/own tool/);
  });

  it("blocks requests that overlap an approved loan but allows other dates", async () => {
    const { alice, bob, carol, toolId } = await scene();
    const first = await bob.mutation(api.loans.request, { toolId, startDate: day(2), endDate: day(5) });
    // Pending requests do not block each other.
    const second = await carol.mutation(api.loans.request, { toolId, startDate: day(4), endDate: day(6) });
    await alice.mutation(api.loans.respond, { loanId: first, decision: "approve" });

    await expect(carol.mutation(api.loans.request, { toolId, startDate: day(5), endDate: day(7) })).rejects.toThrow(/booked/);
    await expect(alice.mutation(api.loans.respond, { loanId: second, decision: "approve" })).rejects.toThrow(/already covers/);
    // The lender is told why there is nothing to approve; the borrower is not.
    const row = async (who: typeof alice, list: typeof api.loans.listMine) => (await who.query(list, {})).find((l) => l.id === second);
    expect(await row(alice, api.loans.listIncoming)).toMatchObject({ can: { approve: false, decline: true }, whyNotApprove: expect.stringMatching(/already covers/) });
    expect(await row(carol, api.loans.listMine)).toMatchObject({ can: { cancel: true }, whyNotApprove: null });
    await expect(carol.mutation(api.loans.request, { toolId, startDate: day(7), endDate: day(8) })).resolves.toBeDefined();
  });

  it("shows availability in the signed-in listing", async () => {
    const { alice, bob, toolId } = await scene();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(0), endDate: day(3) });
    await alice.mutation(api.loans.respond, { loanId, decision: "approve" });
    const [tool] = await bob.query(api.tools.listAll, {});
    expect(tool).toMatchObject({ available: false, onLoanUntil: day(3) });
    expect(await bob.query(api.tools.listAll, { category: "garden" })).toHaveLength(0);
  });

  it("schedules a notification and logs the outcome", async () => {
    const { t, bob, toolId } = await scene();
    await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const events = await t.run((ctx) => ctx.db.query("automationEvents").collect());
    // No webhook configured in tests, so the attempt is recorded as skipped.
    expect(events).toMatchObject([{ kind: "notification", status: "skipped" }]);
  });
});

describe("an unreturned overdue loan", () => {
  /** Bob's loan ended two days ago and the drill is still not back. */
  async function scene() {
    const s = setup();
    const [alice, bob, carol] = await people(s, "alice", "bob", "carol");
    const toolId = await alice.mutation(api.tools.create, toolInput);
    const pending = await carol.mutation(api.loans.request, { toolId, startDate: day(4), endDate: day(5) });
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(0), endDate: day(1) });
    await alice.mutation(api.loans.respond, { loanId, decision: "approve" });
    await s.t.run((ctx) => ctx.db.patch(loanId, { startDate: day(-6), endDate: day(-2) }));
    return { alice, carol, toolId, loanId, pending };
  }

  it("blocks requests that start before it is back, but not later ones", async () => {
    const { carol, toolId } = await scene();
    await expect(carol.mutation(api.loans.request, { toolId, startDate: day(0), endDate: day(1) })).rejects.toThrow(/overdue/);
    await expect(carol.mutation(api.loans.request, { toolId, startDate: day(10), endDate: day(11) })).resolves.toBeDefined();
  });

  it("blocks every approval until it is marked returned", async () => {
    const { alice, loanId, pending } = await scene();
    await expect(alice.mutation(api.loans.respond, { loanId: pending, decision: "approve" })).rejects.toThrow(/overdue/);
    await alice.mutation(api.loans.markReturned, { loanId });
    await alice.mutation(api.loans.respond, { loanId: pending, decision: "approve" });
  });
});
