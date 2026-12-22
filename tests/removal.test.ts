import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { signPayload } from "../convex/lib/hmac";
import { day, people, setup, toolInput } from "./helpers";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("LENDLOOP_SHARED_SECRET", "removal-secret");
  vi.stubEnv("N8N_WEBHOOK_URL", "http://n8n.test/webhook/x");
  fetchMock.mockReset().mockImplementation(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function scene() {
  const s = setup();
  const [alice, bob, carol] = await people(s, "alice", "bob", "carol");
  const toolId = await alice.mutation(api.tools.create, toolInput);
  const admin = s.as("root");
  await admin.mutation(api.users.store, {});
  await s.t.mutation(internal.users.setRole, { clerkId: "root", role: "admin" });
  const settle = () => s.t.finishAllScheduledFunctions(vi.runAllTimers);
  return { ...s, alice, bob, carol, admin, toolId, settle };
}

const sentEvents = () => fetchMock.mock.calls.map(([, init]) => ({ ...JSON.parse(init.body), headers: init.headers, raw: init.body }));

describe("removing a listing", () => {
  it("tells each borrower, over the signed webhook, that their loan is cancelled", async () => {
    const { alice, bob, carol, toolId, settle } = await scene();
    const approved = await bob.mutation(api.loans.request, { toolId, startDate: day(3), endDate: day(4) });
    await alice.mutation(api.loans.respond, { loanId: approved, decision: "approve" });
    await carol.mutation(api.loans.request, { toolId, startDate: day(6), endDate: day(7) });
    await settle();
    fetchMock.mockClear();

    await alice.mutation(api.tools.remove, { toolId });
    await settle();

    const sent = sentEvents();
    expect(sent.map((e) => [e.event, e.status, e.recipientEmail]).sort()).toEqual([
      ["loan_cancelled", "cancelled", "bob@example.test"],
      ["loan_cancelled", "cancelled", "carol@example.test"],
    ]);
    const [{ headers, raw }] = sent;
    expect(headers["x-lendloop-signature"]).toBe(await signPayload("removal-secret", "request-event", headers["x-lendloop-timestamp"], raw));
  });

  it("keeps the loan open when the tool is out, so it can still be chased and returned", async () => {
    const { t, alice, bob, admin, toolId, settle } = await scene();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(0), endDate: day(1) });
    await alice.mutation(api.loans.respond, { loanId, decision: "approve" });
    await settle();
    fetchMock.mockClear();

    await admin.mutation(api.tools.remove, { toolId });
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await alice.query(api.tools.listMine, {})).toHaveLength(0);

    await t.run((ctx) => ctx.db.patch(loanId, { startDate: day(-4), endDate: day(-1) }));
    expect(await t.query(internal.automation.overdueLoans, {})).toMatchObject([{ loanId }]);
    await alice.mutation(api.loans.markReturned, { loanId });
    expect((await bob.query(api.loans.listMine, {}))[0].status).toBe("returned");
  });
});

describe("withdrawing a request", () => {
  it("lets the borrower cancel their own pending request and tells the lender", async () => {
    const { alice, bob, carol, toolId, settle } = await scene();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(3), endDate: day(4) });
    await settle();
    fetchMock.mockClear();

    await expect(carol.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/not found/);
    await expect(alice.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/Decline/);
    await bob.mutation(api.loans.cancel, { loanId });
    await settle();

    expect((await alice.query(api.loans.listIncoming, {}))[0].status).toBe("cancelled");
    expect(sentEvents()).toMatchObject([{ event: "request_withdrawn", recipientEmail: "alice@example.test" }]);
    await expect(bob.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/closed/);
  });
});
