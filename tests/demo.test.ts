import { expect, it } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { day, people, setup, toolInput } from "./helpers";

it("makes the newest approved loan overdue, so the reminder can be tried without waiting", async () => {
  const s = setup();
  const [alice, bob] = await people(s, "alice", "bob");
  const toolId = await alice.mutation(api.tools.create, toolInput);
  await expect(s.t.mutation(internal.demo.makeNewestLoanOverdue, {})).rejects.toThrow(/Approve a request first/);
  const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(0), endDate: day(1) });
  await alice.mutation(api.loans.respond, { loanId, decision: "approve" });
  await s.t.mutation(internal.demo.makeNewestLoanOverdue, {});
  expect(await s.t.query(internal.automation.overdueLoans, {})).toMatchObject([{ loanId, daysOverdue: 2 }]);
});
