import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { day, people, setup, toolInput } from "./helpers";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("LENDLOOP_SHARED_SECRET", "cancel-secret");
  vi.stubEnv("N8N_WEBHOOK_URL", "http://n8n.test/webhook/x");
  fetchMock.mockReset().mockImplementation(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function booking(startDate = day(3), endDate = day(4)) {
  const s = setup();
  const [alice, bob, carol] = await people(s, "alice", "bob", "carol");
  const toolId = await alice.mutation(api.tools.create, toolInput);
  const loanId = await bob.mutation(api.loans.request, { toolId, startDate, endDate });
  await alice.mutation(api.loans.respond, { loanId, decision: "approve" });
  const settle = () => s.t.finishAllScheduledFunctions(vi.runAllTimers);
  await settle();
  fetchMock.mockClear();
  const status = async () => (await bob.query(api.loans.listMine, {})).find((l) => l.id === loanId)!.status;
  const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
  return { ...s, alice, bob, carol, toolId, loanId, settle, status, sent };
}

describe("cancelling an approved booking", () => {
  it("lets the lender cancel when the tool was not handed over, and tells the borrower", async () => {
    const { alice, carol, loanId, settle, status, sent } = await booking(day(0), day(2));
    await expect(carol.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/not found/);
    await alice.mutation(api.loans.cancel, { loanId });
    await settle();
    expect(await status()).toBe("cancelled");
    expect(sent()).toMatchObject([{ event: "loan_cancelled", recipientEmail: "bob@example.test" }]);
    await expect(alice.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/cannot be cancelled/);
  });

  it("lets the borrower cancel before the start date, and tells the lender", async () => {
    const { bob, loanId, settle, status, sent } = await booking();
    await bob.mutation(api.loans.cancel, { loanId });
    await settle();
    expect(await status()).toBe("cancelled");
    expect(sent()).toMatchObject([{ event: "request_withdrawn", recipientEmail: "alice@example.test" }]);
  });

  it("does not let the borrower cancel once the start date has arrived", async () => {
    const { bob, loanId } = await booking(day(0), day(2));
    await expect(bob.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/before its start date/);
  });

  it("leaves pending requests to be declined by the lender, not cancelled", async () => {
    const { alice, carol, toolId } = await booking();
    const pending = await carol.mutation(api.loans.request, { toolId, startDate: day(8), endDate: day(9) });
    await expect(alice.mutation(api.loans.cancel, { loanId: pending })).rejects.toThrow(/Decline/);
  });
});

describe("marking returned", () => {
  it("is refused before the start date", async () => {
    const { alice, loanId } = await booking();
    await expect(alice.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(/not started/);
  });

  it("is refused for a waiting loan", async () => {
    const { t, alice, carol, toolId, loanId } = await booking();
    const later = await carol.mutation(api.loans.request, { toolId, startDate: day(6), endDate: day(8) });
    await alice.mutation(api.loans.respond, { loanId: later, decision: "approve" });
    await t.run(async (ctx) => {
      await ctx.db.patch(loanId, { startDate: day(-5), endDate: day(-3) });
      await ctx.db.patch(later, { startDate: day(-1), endDate: day(1) });
    });
    await expect(alice.mutation(api.loans.markReturned, { loanId: later })).rejects.toThrow(/not come back/);
  });

  it("tells the client whether a booking has started", async () => {
    const { bob } = await booking();
    expect((await bob.query(api.loans.listMine, {}))[0].state).toBe("booked");
  });
});
