import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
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
