import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { day, people, setup, toolInput } from "./helpers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/**
 * Alice's drill has two bookings. Bob's (made second) has run past its end date
 * without being returned; Carol's later booking has started in the meantime.
 */
async function queue() {
  const s = setup();
  const [alice, bob, carol] = await people(s, "alice", "bob", "carol");
  const toolId = await alice.mutation(api.tools.create, toolInput);
  const later = await carol.mutation(api.loans.request, { toolId, startDate: day(5), endDate: day(7) });
  const first = await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(3) });
  await alice.mutation(api.loans.respond, { loanId: later, decision: "approve" });
  await alice.mutation(api.loans.respond, { loanId: first, decision: "approve" });
  await s.t.run(async (ctx) => {
    await ctx.db.patch(first, { startDate: day(-7), endDate: day(-5) });
    await ctx.db.patch(later, { startDate: day(-3), endDate: day(-1) });
  });
  return { ...s, alice, bob, carol, toolId, first, later };
}

describe("availability with queued bookings", () => {
  it("reports the loan that started first, not the one created first", async () => {
    const { carol } = await queue();
    const [tool] = await carol.query(api.tools.listAll, {});
    expect(tool).toMatchObject({ available: false, overdue: true, availableFrom: day(-5) });
  });
});

describe("a booking queued behind a tool that has not come back", () => {
  it("is waiting, never overdue", async () => {
    const { alice, carol, first, later } = await queue();
    const [mine] = await carol.query(api.loans.listMine, {});
    expect(mine).toMatchObject({ id: later, status: "approved", waiting: true, overdue: false });
    const incoming = await alice.query(api.loans.listIncoming, {});
    expect(incoming.find((l) => l.id === first)).toMatchObject({ waiting: false, overdue: true });
  });

  it("is not reminded", async () => {
    const { t, first } = await queue();
    const due = await t.query(internal.automation.overdueLoans, {});
    expect(due.map((l) => l.loanId)).toEqual([first]);
  });

  it("is not waiting while the earlier loan is still within its dates", async () => {
    const { t, carol, first } = await queue();
    await t.run((ctx) => ctx.db.patch(first, { endDate: day(1) }));
    expect((await carol.query(api.loans.listMine, {}))[0].waiting).toBe(false);
  });

  it("is cancelled, and the borrower told, if its dates have passed when the tool comes back", async () => {
    const { alice, carol, first } = await queue();
    await alice.mutation(api.loans.markReturned, { loanId: first });
    expect((await carol.query(api.loans.listMine, {}))[0]).toMatchObject({ status: "cancelled", overdue: false });
  });

  it("stays booked if it still has days left when the tool comes back", async () => {
    const { t, alice, carol, first, later } = await queue();
    await t.run((ctx) => ctx.db.patch(later, { endDate: day(0) }));
    await alice.mutation(api.loans.markReturned, { loanId: first });
    expect((await carol.query(api.loans.listMine, {}))[0]).toMatchObject({ status: "approved", waiting: false });
  });

  it("is cancelled when the listing is removed, while the loan that is out stays open", async () => {
    const { alice, t, toolId, first, later } = await queue();
    await t.mutation(internal.users.setRole, { clerkId: "alice", role: "admin" });
    await alice.mutation(api.tools.remove, { toolId });
    const status = await t.run(async (ctx) => [(await ctx.db.get(first))!.status, (await ctx.db.get(later))!.status]);
    expect(status).toEqual(["approved", "cancelled"]);
  });
});
