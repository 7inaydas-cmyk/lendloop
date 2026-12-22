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
    expect(tool).toMatchObject({ available: false, overdue: true, onLoanUntil: day(-5) });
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

  it("can be cancelled by its borrower, who never had the tool", async () => {
    const { carol, later } = await queue();
    expect((await carol.query(api.loans.listMine, {}))[0].borrowerCanCancel).toBe(true);
    await carol.mutation(api.loans.cancel, { loanId: later });
    expect((await carol.query(api.loans.listMine, {}))[0].status).toBe("cancelled");
  });

  it("is cancelled when the listing is removed, while the loan that is out stays open", async () => {
    const { alice, t, toolId, first, later } = await queue();
    await t.mutation(internal.users.setRole, { clerkId: "alice", role: "admin" });
    await alice.mutation(api.tools.remove, { toolId });
    const status = await t.run(async (ctx) => [(await ctx.db.get(first))!.status, (await ctx.db.get(later))!.status]);
    expect(status).toEqual(["approved", "cancelled"]);
  });
});

// The tool is free again, but only the lender knows whether the next borrower got it.
describe("a booking that had begun before the tool came back", () => {
  const releases = {
    returned: (q: Awaited<ReturnType<typeof queue>>) => q.alice.mutation(api.loans.markReturned, { loanId: q.first }),
    cancelled: (q: Awaited<ReturnType<typeof queue>>) => q.alice.mutation(api.loans.cancel, { loanId: q.first }),
  };

  for (const [how, release] of Object.entries(releases)) {
    it(`stays open and unreminded until the lender decides, when the earlier loan is ${how}`, async () => {
      const q = await queue();
      await release(q);
      expect((await q.carol.query(api.loans.listMine, {}))[0]).toMatchObject({
        status: "approved", awaitingHandover: true, waiting: false, overdue: false, borrowerCanCancel: true,
      });
      expect(await q.t.query(internal.automation.overdueLoans, {})).toEqual([]);
      expect((await q.carol.query(api.tools.listAll, {}))[0]).toMatchObject({ available: true, overdue: false });
      expect(await q.t.query(api.tools.listPublic, {})).toHaveLength(1);
    });
  }

  it("is an ordinary loan, chased and returned as usual, once the lender confirms the handover", async () => {
    const q = await queue();
    await releases.returned(q);
    await expect(q.carol.mutation(api.loans.confirmHandover, { loanId: q.later })).rejects.toThrow(/not found/);
    await q.alice.mutation(api.loans.confirmHandover, { loanId: q.later });
    expect((await q.carol.query(api.loans.listMine, {}))[0]).toMatchObject({ awaitingHandover: false, overdue: true, borrowerCanCancel: false });
    expect((await q.t.query(internal.automation.overdueLoans, {})).map((l) => l.loanId)).toEqual([q.later]);
    await q.alice.mutation(api.loans.markReturned, { loanId: q.later });
    expect((await q.carol.query(api.loans.listMine, {}))[0].status).toBe("returned");
  });

  it("can be closed by the lender when it was never handed over", async () => {
    const q = await queue();
    await releases.returned(q);
    await q.alice.mutation(api.loans.cancel, { loanId: q.later });
    expect((await q.carol.query(api.loans.listMine, {}))[0].status).toBe("cancelled");
  });

  it("does not hold up approvals for other days", async () => {
    const q = await queue();
    await releases.returned(q);
    const loanId = await q.bob.mutation(api.loans.request, { toolId: q.toolId, startDate: day(0), endDate: day(1) });
    await q.alice.mutation(api.loans.respond, { loanId, decision: "approve" });
    expect((await q.bob.query(api.loans.listMine, {}))[0]).toMatchObject({ status: "approved", waiting: false });
  });

  it("applies to every booking in the queue, and each waits for the one before it", async () => {
    const q = await queue();
    const dave = q.as("dave");
    await dave.mutation(api.users.store, {});
    const last = await q.t.run(async (ctx) => {
      const { toolId, toolName, ownerId, status } = (await ctx.db.get(q.later))!;
      const daveUser = (await ctx.db.query("users").collect()).find((u) => u.clerkId === "dave")!;
      await ctx.db.patch(q.later, { startDate: day(-4), endDate: day(-3) });
      return await ctx.db.insert("loans", { toolId, toolName, ownerId, status, borrowerId: daveUser._id, startDate: day(-2), endDate: day(-1) });
    });
    await releases.returned(q);
    expect((await dave.query(api.loans.listMine, {}))[0]).toMatchObject({ awaitingHandover: true, overdue: false });
    await q.alice.mutation(api.loans.confirmHandover, { loanId: q.later });
    expect((await dave.query(api.loans.listMine, {}))[0]).toMatchObject({ waiting: true, overdue: false });
    await expect(q.alice.mutation(api.loans.confirmHandover, { loanId: last })).rejects.toThrow(/has not come back/);
  });

  it("cannot be confirmed late, once someone else has the tool, but can still be marked returned", async () => {
    const q = await queue();
    await releases.returned(q);
    const loanId = await q.bob.mutation(api.loans.request, { toolId: q.toolId, startDate: day(0), endDate: day(1) });
    await q.alice.mutation(api.loans.respond, { loanId, decision: "approve" });
    await q.t.run((ctx) => ctx.db.patch(loanId, { startDate: day(-1), endDate: day(-1) }));
    await q.t.run((ctx) => ctx.db.patch(q.later, { startDate: day(-3), endDate: day(-2) }));
    const held = (await q.alice.query(api.loans.listIncoming, {})).find((l) => l.id === q.later)!;
    expect(held).toMatchObject({ awaitingHandover: true, canConfirmHandover: false });
    await expect(q.alice.mutation(api.loans.confirmHandover, { loanId: q.later })).rejects.toThrow(/later booking has started/);
    await q.alice.mutation(api.loans.markReturned, { loanId: q.later });
    // Bob, who has it now, is still chased.
    expect((await q.t.query(internal.automation.overdueLoans, {})).map((l) => l.loanId)).toEqual([loanId]);
  });

  it("tells an owner deleting the listing that cancelling is an option", async () => {
    const q = await queue();
    await q.t.run((ctx) => ctx.db.patch(q.later, { endDate: day(0) }));
    await releases.returned(q);
    await expect(q.alice.mutation(api.tools.remove, { toolId: q.toolId })).rejects.toThrow(/cancel the booking if it was not handed over/);
  });

  it("cannot be confirmed after someone else has had the tool and returned it", async () => {
    const q = await queue();
    await releases.returned(q);
    const loanId = await q.bob.mutation(api.loans.request, { toolId: q.toolId, startDate: day(0), endDate: day(1) });
    await q.alice.mutation(api.loans.respond, { loanId, decision: "approve" });
    await q.alice.mutation(api.loans.markReturned, { loanId });
    const held = (await q.alice.query(api.loans.listIncoming, {})).find((l) => l.id === q.later)!;
    expect(held).toMatchObject({ awaitingHandover: true, canConfirmHandover: false });
    await expect(q.alice.mutation(api.loans.confirmHandover, { loanId: q.later })).rejects.toThrow(/later booking has started/);
  });

  it("survives the listing being removed, since the borrower may have the tool", async () => {
    const q = await queue();
    await releases.returned(q);
    await q.alice.mutation(api.tools.remove, { toolId: q.toolId });
    expect((await q.carol.query(api.loans.listMine, {}))[0]).toMatchObject({ status: "approved", awaitingHandover: true });
    await q.alice.mutation(api.loans.confirmHandover, { loanId: q.later });
    expect((await q.t.query(internal.automation.overdueLoans, {})).map((l) => l.loanId)).toEqual([q.later]);
  });
});
