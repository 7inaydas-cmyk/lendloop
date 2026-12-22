import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { signPayload, type Purpose } from "../convex/lib/hmac";
import { day, people, setup, toolInput } from "./helpers";

const SECRET = "http-test-secret";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("LENDLOOP_SHARED_SECRET", SECRET);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function signed(purpose: Purpose, body: string, offsetSeconds = 0, secret = SECRET) {
  const timestamp = String(Math.floor(Date.now() / 1000) + offsetSeconds);
  return {
    "x-lendloop-timestamp": timestamp,
    "x-lendloop-signature": await signPayload(secret, purpose, timestamp, body),
  };
}

/** An approved loan whose end date has passed (we edit the row directly). */
async function overdueScene() {
  const s = setup();
  const [alice, bob] = await people(s, "alice", "bob");
  const toolId = await alice.mutation(api.tools.create, toolInput);
  const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(0), endDate: day(1) });
  await alice.mutation(api.loans.respond, { loanId, decision: "approve" });
  await s.t.run((ctx) => ctx.db.patch(loanId, { startDate: day(-6), endDate: day(-2) }));
  return { ...s, alice, bob, loanId };
}

describe("overdue endpoint", () => {
  it("returns overdue loans with only the fields a reminder needs", async () => {
    const { t, loanId } = await overdueScene();
    const res = await t.fetch("/n8n/overdue", { method: "GET", headers: await signed("overdue-list", "") });
    expect(res.status).toBe(200);
    const { loans } = await res.json();
    expect(loans).toEqual([
      { loanId, toolName: "Cordless drill", borrowerEmail: "bob@example.test", endDate: day(-2), daysOverdue: 2, idempotencyKey: `${loanId}:${day(0)}` },
    ]);
  });

  it("still returns an overdue loan when the borrower has no email", async () => {
    const { t, bob, loanId } = await overdueScene();
    await t.run(async (ctx) => {
      const loan = await ctx.db.get(loanId);
      await ctx.db.patch(loan!.borrowerId, { email: undefined });
    });
    const res = await t.fetch("/n8n/overdue", { method: "GET", headers: await signed("overdue-list", "") });
    const { loans } = await res.json();
    expect(loans).toMatchObject([{ loanId, borrowerEmail: null }]);

    const body = JSON.stringify({ idempotencyKey: loans[0].idempotencyKey, loanId, status: "failed", detail: "Borrower has no email address" });
    await t.fetch("/n8n/reminder-status", { method: "POST", body, headers: await signed("reminder-status", body) });
    expect((await bob.query(api.loans.listMine, {}))[0]).toMatchObject({ reminderFailed: true, lastReminderAt: null });
  });

  it("rejects missing, wrong and expired signatures", async () => {
    const { t } = await overdueScene();
    expect((await t.fetch("/n8n/overdue", { method: "GET" })).status).toBe(401);
    expect((await t.fetch("/n8n/overdue", { method: "GET", headers: await signed("overdue-list", "", 0, "wrong") })).status).toBe(401);
    expect((await t.fetch("/n8n/overdue", { method: "GET", headers: await signed("overdue-list", "", -3600) })).status).toBe(401);
  });

  it("rejects everything when no secret is configured", async () => {
    vi.stubEnv("LENDLOOP_SHARED_SECRET", "");
    const { t } = await overdueScene();
    expect((await t.fetch("/n8n/overdue", { method: "GET", headers: await signed("overdue-list", "", 0, "anything") })).status).toBe(401);
  });
});

describe("reminder write-back", () => {
  it("is idempotent: a retried key creates no second record", async () => {
    const { t, bob, loanId } = await overdueScene();
    const body = JSON.stringify({ idempotencyKey: `${loanId}:${day(0)}`, loanId, status: "sent" });
    const post = async () => t.fetch("/n8n/reminder-status", { method: "POST", body, headers: await signed("reminder-status", body) });

    const first = await post();
    expect(await first.json()).toEqual({ duplicate: false });
    const second = await post();
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ duplicate: true });

    const events = await t.run((ctx) => ctx.db.query("automationEvents").collect());
    expect(events.filter((e) => e.kind === "reminder")).toHaveLength(1);

    // The bonus line: the borrower sees when the last reminder went out.
    const [loan] = await bob.query(api.loans.listMine, {});
    expect(loan.lastReminderAt).not.toBeNull();
    expect(loan.state).toBe("overdue");
  });

  it("lets a later success replace a failure, and ignores a repeated success", async () => {
    const { t, loanId } = await overdueScene();
    const post = async (status: string) => {
      const body = JSON.stringify({ idempotencyKey: `${loanId}:${day(0)}`, loanId, status });
      const res = await t.fetch("/n8n/reminder-status", { method: "POST", body, headers: await signed("reminder-status", body) });
      return res.json();
    };
    expect(await post("failed")).toEqual({ duplicate: false });
    expect(await post("sent")).toEqual({ duplicate: false });
    expect(await post("sent")).toEqual({ duplicate: true });
    expect(await post("failed")).toEqual({ duplicate: true });
    expect(await t.run((ctx) => ctx.db.query("automationEvents").collect())).toMatchObject([{ status: "sent" }]);
  });

  it("shows when the reminder went out, not when it first failed", async () => {
    const { t, bob, loanId } = await overdueScene();
    const post = async (status: string) => {
      const body = JSON.stringify({ idempotencyKey: `${loanId}:${day(0)}`, loanId, status });
      await t.fetch("/n8n/reminder-status", { method: "POST", body, headers: await signed("reminder-status", body) });
    };
    await post("failed");
    vi.setSystemTime(Date.now() + 60 * 60_000);
    const sentAt = Date.now();
    await post("sent");
    expect((await bob.query(api.loans.listMine, {}))[0].lastReminderAt).toBeGreaterThanOrEqual(sentAt);
  });

  it("records the same loan again on a different day", async () => {
    const { t, loanId } = await overdueScene();
    for (const date of [day(0), day(1)]) {
      const body = JSON.stringify({ idempotencyKey: `${loanId}:${date}`, loanId, status: "sent" });
      await t.fetch("/n8n/reminder-status", { method: "POST", body, headers: await signed("reminder-status", body) });
    }
    expect(await t.run((ctx) => ctx.db.query("automationEvents").collect())).toHaveLength(2);
  });

  it("rejects unsigned posts, bad bodies and unknown loans", async () => {
    const { t, loanId } = await overdueScene();
    const body = JSON.stringify({ idempotencyKey: "k1", loanId, status: "sent" });
    expect((await t.fetch("/n8n/reminder-status", { method: "POST", body })).status).toBe(401);
    const tampered = body.replace("sent", "failed");
    expect((await t.fetch("/n8n/reminder-status", { method: "POST", body: tampered, headers: await signed("reminder-status", body) })).status).toBe(401);
    const bad = JSON.stringify({ idempotencyKey: "k2", loanId, status: "weird" });
    expect((await t.fetch("/n8n/reminder-status", { method: "POST", body: bad, headers: await signed("reminder-status", bad) })).status).toBe(400);
    const unknown = JSON.stringify({ idempotencyKey: "k3", loanId: "nope", status: "sent" });
    expect((await t.fetch("/n8n/reminder-status", { method: "POST", body: unknown, headers: await signed("reminder-status", unknown) })).status).toBe(404);
    expect(await t.run((ctx) => ctx.db.query("automationEvents").collect())).toHaveLength(0);
  });

  it("records workflow failures once per key", async () => {
    const { t } = await overdueScene();
    const body = JSON.stringify({ idempotencyKey: "exec-42", detail: "HTTP node failed" });
    for (let i = 0; i < 2; i++) {
      await t.fetch("/n8n/workflow-failure", { method: "POST", body, headers: await signed("workflow-failure", body) });
    }
    const events = await t.run((ctx) => ctx.db.query("automationEvents").collect());
    expect(events).toMatchObject([{ kind: "workflow_failure", status: "failed" }]);
  });
});

describe("a signature is bound to its destination", () => {
  const routes = [
    { purpose: "overdue-list", path: "/n8n/overdue", method: "GET" },
    { purpose: "reminder-status", path: "/n8n/reminder-status", method: "POST" },
    { purpose: "workflow-failure", path: "/n8n/workflow-failure", method: "POST" },
  ] as const;
  const purposes = ["request-event", ...routes.map((r) => r.purpose)] as const;

  it("is rejected at every other route", async () => {
    const { t, loanId } = await overdueScene();
    for (const route of routes) {
      const body = route.method === "GET" ? "" : JSON.stringify({ idempotencyKey: "x", loanId, status: "sent", detail: "x" });
      for (const purpose of purposes) {
        const res = await t.fetch(route.path, { method: route.method, body: body || undefined, headers: await signed(purpose, body) });
        expect([route.path, purpose, res.status === 401]).toEqual([route.path, purpose, purpose !== route.purpose]);
      }
    }
  });
});

describe("running the overdue workflow twice", () => {
  const overdue = async (t: Awaited<ReturnType<typeof overdueScene>>["t"]) =>
    (await (await t.fetch("/n8n/overdue", { method: "GET", headers: await signed("overdue-list", "") })).json()).loans;

  it("does not offer a loan again on the day it was reminded, but does the next day", async () => {
    vi.setSystemTime(new Date("2026-12-22T23:00:00Z"));
    const { t, loanId } = await overdueScene();
    const [{ idempotencyKey }] = await overdue(t);
    const body = JSON.stringify({ idempotencyKey, loanId, status: "sent" });
    await t.fetch("/n8n/reminder-status", { method: "POST", body, headers: await signed("reminder-status", body) });
    expect(await overdue(t)).toEqual([]);

    vi.setSystemTime(new Date("2026-12-23T00:01:00Z"));
    expect(await overdue(t)).toMatchObject([{ loanId, idempotencyKey: `${loanId}:2026-12-23` }]);
  });
});

describe("outbound notification webhook", () => {
  it("sends a signed minimal payload", async () => {
    vi.stubEnv("N8N_WEBHOOK_URL", "http://n8n.test/webhook/x");
    const fetchMock = vi.fn().mockImplementation(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const { t, loanId } = await overdueScene();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const [, init] = fetchMock.mock.calls[0];
    const sent = JSON.parse(init.body);
    expect(Object.keys(sent).sort()).toEqual(
      ["endDate", "event", "eventId", "loanId", "recipientEmail", "recipientId", "startDate", "status", "toolName"],
    );
    expect(init.headers["x-lendloop-signature"]).toBe(
      await signPayload(SECRET, "request-event", init.headers["x-lendloop-timestamp"], init.body),
    );
    expect(sent.loanId).toBe(loanId);
  });

  it("retries with backoff and finally records a visible failure", async () => {
    vi.stubEnv("N8N_WEBHOOK_URL", "http://n8n.test/webhook/x");
    const fetchMock = vi.fn().mockResolvedValue(new Response("down", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const s = setup();
    const [alice, bob] = await people(s, "alice", "bob");
    const toolId = await alice.mutation(api.tools.create, toolInput);
    await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).toHaveBeenCalledTimes(4);
    const events = await s.t.run((ctx) => ctx.db.query("automationEvents").collect());
    expect(events.map((e) => e.status)).toEqual(["retrying", "retrying", "retrying", "failed"]);
  });

  it("records a failure when the recipient has no email address", async () => {
    vi.stubEnv("N8N_WEBHOOK_URL", "http://n8n.test/webhook/x");
    const fetchMock = vi.fn().mockImplementation(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const s = setup();
    const [bob] = await people(s, "bob");
    const alice = s.t.withIdentity({ subject: "alice", name: "alice" });
    await alice.mutation(api.users.store, {});
    const toolId = await alice.mutation(api.tools.create, toolInput);
    await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).not.toHaveBeenCalled();
    expect((await bob.query(api.loans.listMine, {}))[0].notificationStatus).toBe("failed");
  });

  it("does not trust a 200 from a workflow that failed half way", async () => {
    // Seen with n8n 1.123: it answers 200 when a node fails before Respond to Webhook.
    vi.stubEnv("N8N_WEBHOOK_URL", "http://n8n.test/webhook/x");
    const fetchMock = vi.fn().mockImplementation(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const s = setup();
    const [alice, bob] = await people(s, "alice", "bob");
    const toolId = await alice.mutation(api.tools.create, toolInput);
    await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).toHaveBeenCalledTimes(1); // n8n has the event, so a retry would only be skipped as a repeat
    expect((await bob.query(api.loans.listMine, {}))[0].notificationStatus).toBe("failed");
  });
});
