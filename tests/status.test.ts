import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { day, people, setup, toolInput } from "./helpers";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("LENDLOOP_SHARED_SECRET", "status-secret");
  vi.stubEnv("N8N_WEBHOOK_URL", "http://n8n.test/webhook/x");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function scene() {
  const s = setup();
  const [alice, bob] = await people(s, "alice", "bob");
  const toolId = await alice.mutation(api.tools.create, toolInput);
  const request = () => bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
  const status = async () => (await bob.query(api.loans.listMine, {}))[0].notificationStatus;
  return { ...s, alice, bob, request, status };
}

/** n8n is down for one event and up for every other. */
function failOnly(event: string) {
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) =>
    Response.json({ ok: true }, { status: JSON.parse(init.body).event === event ? 503 : 200 })));
}

describe("notification status on a loan", () => {
  it("is not overwritten by an older event that gives up later", async () => {
    failOnly("request_created");
    const { t, alice, request, status } = await scene();
    const loanId = await request();
    vi.advanceTimersByTime(1000);
    await alice.mutation(api.loans.respond, { loanId, decision: "approve" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await status()).toBe("sent");
  });

  it("drops a retry that a later change has overtaken", async () => {
    failOnly("request_approved");
    const { t, alice, request } = await scene();
    const loanId = await request();
    await alice.mutation(api.loans.respond, { loanId, decision: "approve" });
    vi.advanceTimersByTime(0); // the first attempts go out, and n8n is down for the approval
    await t.finishInProgressScheduledFunctions();
    await alice.mutation(api.loans.cancel, { loanId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const events = (await t.run((ctx) => ctx.db.query("automationEvents").collect())).filter((e) => e.event === "request_approved");
    expect(events.map((e) => e.status)).toEqual(["retrying", "skipped"]);
  });

  it("goes by when an event was first sent, not when its attempt finished", async () => {
    const { t, request, status } = await scene();
    const loanId = await request();
    const log = (event: string, outcome: string, queuedAt: number) =>
      t.mutation(internal.automation.logNotification, { idempotencyKey: `${loanId}:${event}:1`, loanId, status: outcome, attempt: 1, queuedAt });
    await log("request_approved", "sent", 2000);
    await log("request_created", "failed", 1000); // a slow call that timed out afterwards
    expect(await status()).toBe("sent");
  });

  it("is not pushed out by daily reminders", async () => {
    failOnly("request_created");
    const { t, request, status } = await scene();
    const loanId = await request();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await t.run(async (ctx) => {
      for (let i = 0; i < 40; i++) {
        await ctx.db.insert("automationEvents", { kind: "reminder", status: "sent", loanId, idempotencyKey: `r${i}` });
      }
    });
    expect(await status()).toBe("failed");
  });
});

describe("admin automation list", () => {
  it("says which tool, event and attempt an entry is about", async () => {
    const { t, as, request } = await scene();
    const admin = as("root");
    await admin.mutation(api.users.store, {});
    await t.mutation(internal.users.setRole, { clerkId: "root", role: "admin" });
    failOnly("request_created");
    await request();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [latest] = await admin.query(api.automation.recentEvents, {});
    expect(latest).toMatchObject({ toolName: "Cordless drill", event: "request_created", attempt: 4, status: "failed" });
  });
});
