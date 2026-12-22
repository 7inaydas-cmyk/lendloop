import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { MAX_OPEN_REQUESTS } from "../convex/lib/constants";
import { day, people, setup, toolInput } from "./helpers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function scene() {
  const s = setup();
  const [alice, bob] = await people(s, "alice", "bob");
  const toolId = await alice.mutation(api.tools.create, toolInput);
  return { ...s, alice, bob, toolId };
}

describe("loan lists", () => {
  it("always include open loans, however much newer history there is", async () => {
    const { t, alice, bob, toolId } = await scene();
    const pending = await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    const approved = await bob.mutation(api.loans.request, { toolId, startDate: day(4), endDate: day(5) });
    await alice.mutation(api.loans.respond, { loanId: approved, decision: "approve" });
    await t.run(async (ctx) => {
      const { toolId: tool, toolName, ownerId, borrowerId, startDate, endDate } = (await ctx.db.get(pending))!;
      const loan = { toolId: tool, toolName, ownerId, borrowerId, startDate, endDate };
      for (let i = 0; i < 210; i++) await ctx.db.insert("loans", { ...loan, status: "returned" });
    });
    await t.mutation(internal.users.setRole, { clerkId: "alice", role: "admin" });

    for (const list of [
      await bob.query(api.loans.listMine, {}),
      await alice.query(api.loans.listIncoming, {}),
      await alice.query(api.loans.listAll, {}),
    ]) {
      expect(list.map((l) => l.id)).toEqual(expect.arrayContaining([pending, approved]));
      // History is limited separately.
      expect(list.length).toBeLessThanOrEqual(102);
    }
  });

  it("cap one borrower's open requests, with a clear message", async () => {
    const { alice, bob, toolId } = await scene();
    const ask = (i: number) => bob.mutation(api.loans.request, { toolId, startDate: day(i), endDate: day(i) });
    const first = await ask(1);
    await alice.mutation(api.loans.respond, { loanId: first, decision: "approve" });
    for (let i = 2; i <= MAX_OPEN_REQUESTS; i++) await ask(i);
    await expect(ask(MAX_OPEN_REQUESTS + 1)).rejects.toThrow(/open requests/);
    await bob.mutation(api.loans.cancel, { loanId: first });
    await expect(ask(MAX_OPEN_REQUESTS + 1)).resolves.toBeDefined();
  });
});

describe("order", () => {
  it("puts loans that are still open above closed ones, newest first", async () => {
    const s = setup();
    const [alice, bob] = await people(s, "alice", "bob");
    const toolId = await alice.mutation(api.tools.create, toolInput);
    const ask = (d: number) => bob.mutation(api.loans.request, { toolId, startDate: day(d), endDate: day(d) });
    const [open1, open2, closed] = [await ask(1), await ask(2), await ask(3)];
    await alice.mutation(api.loans.respond, { loanId: closed, decision: "decline" });
    expect((await alice.query(api.loans.listIncoming, {})).map((l) => l.id)).toEqual([open2, open1, closed]);
  });
});
