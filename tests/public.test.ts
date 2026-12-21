import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { day, people, setup, toolInput } from "./helpers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("public listing", () => {
  it("returns only name and category, with no owner data", async () => {
    const s = setup();
    const [alice] = await people(s, "alice");
    await alice.mutation(api.tools.create, toolInput);
    const result = await s.t.query(api.tools.listPublic, {});
    expect(result).toEqual([{ name: "Cordless drill", category: "power tools" }]);
    expect(Object.keys(result[0]).sort()).toEqual(["category", "name"]);
  });

  it("hides tools that are currently on loan", async () => {
    const s = setup();
    const [alice, bob] = await people(s, "alice", "bob");
    const toolId = await alice.mutation(api.tools.create, toolInput);
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(0), endDate: day(2) });
    expect(await s.t.query(api.tools.listPublic, {})).toHaveLength(1);
    await alice.mutation(api.loans.respond, { loanId, decision: "approve" });
    expect(await s.t.query(api.tools.listPublic, {})).toHaveLength(0);
    await alice.mutation(api.loans.markReturned, { loanId });
    expect(await s.t.query(api.tools.listPublic, {})).toHaveLength(1);
  });

  it("gives signed-out callers nothing from the private queries", async () => {
    const { t } = setup();
    expect(await t.query(api.tools.listAll, {})).toEqual([]);
    expect(await t.query(api.loans.listMine, {})).toEqual([]);
  });
});
