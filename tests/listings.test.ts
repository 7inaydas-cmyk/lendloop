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
