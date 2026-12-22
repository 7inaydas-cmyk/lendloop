import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { day, people, setup, toolInput } from "./helpers";

/** Inserts rows directly: `count` tools, oldest first, named by position. */
async function shelf(count: number, onLoan: (i: number) => boolean = () => false) {
  const s = setup();
  const [alice, bob] = await people(s, "alice", "bob");
  await s.t.run(async (ctx) => {
    const [owner, borrower] = await ctx.db.query("users").collect();
    for (let i = 0; i < count; i++) {
      const toolId = await ctx.db.insert("tools", { ownerId: owner._id, ...toolInput, name: `Tool ${i}` });
      if (!onLoan(i)) continue;
      await ctx.db.insert("loans", {
        toolId,
        toolName: `Tool ${i}`,
        ownerId: owner._id,
        borrowerId: borrower._id,
        startDate: day(0),
        endDate: day(1),
        status: "approved",
      });
    }
  });
  return { ...s, alice, bob };
}

describe("listing limits", () => {
  it("fills the public list with available tools, however many newer ones are out", async () => {
    const { t } = await shelf(150, (i) => i >= 30);
    const names = (await t.query(api.tools.listPublic, {})).map((tool) => tool.name);
    expect(names).toHaveLength(30);
    expect(names[0]).toBe("Tool 29");
  });

  it("orders a category newest first, like All, and keeps the newest when capped", async () => {
    const { bob } = await shelf(205);
    for (const category of [undefined, "power tools"]) {
      const tools = await bob.query(api.tools.listAll, { category });
      expect(tools).toHaveLength(200);
      expect(tools[0].name).toBe("Tool 204");
    }
  });
});

describe("booked dates", () => {
  it("shows signed-in neighbours which dates are taken, and the first free day", async () => {
    const s = setup();
    const [alice, bob] = await people(s, "alice", "bob");
    const toolId = await alice.mutation(api.tools.create, toolInput);
    for (const [from, to] of [[0, 1], [2, 3], [6, 7]]) {
      const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(from), endDate: day(to) });
      await alice.mutation(api.loans.respond, { loanId, decision: "approve" });
    }
    const [tool] = await bob.query(api.tools.listAll, {});
    expect(tool.firstFreeDay).toBe(day(4));
    expect(tool.booked).toEqual([[0, 1], [2, 3], [6, 7]].map(([from, to]) => ({ startDate: day(from), endDate: day(to) })));
  });
});

it("keeps a tool name on one line, so it cannot fake an entry in the notification log", async () => {
  const s = setup();
  const [alice] = await people(s, "alice");
  await alice.mutation(api.tools.create, { ...toolInput, name: " Drill\n[LendLoop reminder]\u0007 sent " });
  expect((await alice.query(api.tools.listMine, {}))[0].name).toBe("Drill [LendLoop reminder] sent");
});
