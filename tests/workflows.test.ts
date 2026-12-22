// @vitest-environment node
// Runs the Code nodes from the exported workflow JSON with n8n's globals stubbed.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const SECRET = "workflow-secret";
const AsyncFunction = (async () => {}).constructor as new (...args: string[]) => (...args: unknown[]) => Promise<{ json: Record<string, unknown> }[]>;

type Item = { json: unknown };

async function runNode(file: string, name: string, items: Item[], { raw = Buffer.alloc(0) as Buffer | null } = {}) {
  const workflow = JSON.parse(readFileSync(`n8n/workflows/${file}`, "utf8"));
  const code = workflow.nodes.find((n: { name: string }) => n.name === name).parameters.jsCode;
  const run = new AsyncFunction("require", "$env", "$input", "console", code);
  const quiet = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const context = { helpers: { getBinaryDataBuffer: async () => { if (!raw) throw new Error("no binary data"); return raw; } } };
  return run.call(context, createRequire(import.meta.url), { LENDLOOP_SHARED_SECRET: SECRET }, { first: () => items[0], all: () => items }, quiet);
}

describe("request notification workflow", () => {
  const verify = (sent: string, signedText = sent, purpose = "request-event") => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", SECRET).update(`${timestamp}.${purpose}.${signedText}`).digest("hex");
    const headers = { "x-lendloop-timestamp": timestamp, "x-lendloop-signature": signature };
    return runNode("01-request-notification.json", "Verify signature", [{ json: { headers, body: JSON.parse(sent) } }], { raw: Buffer.from(sent) });
  };

  it("verifies the signature over the bytes received, not a re-serialised copy", async () => {
    // Valid JSON that JSON.stringify would not reproduce byte for byte.
    const sent = '{ "toolName": "Cr\\u00eape pan – 30cm" }';
    const [{ json }] = await verify(sent);
    expect(json).toMatchObject({ valid: true, payload: { toolName: "Crêpe pan – 30cm" } });
    const [tampered] = await verify(sent, JSON.stringify(JSON.parse(sent)));
    expect(tampered.json).toMatchObject({ valid: false, payload: null });
  });

  it("rejects a request without a readable body instead of failing", async () => {
    const headers = { "x-lendloop-timestamp": String(Math.floor(Date.now() / 1000)), "x-lendloop-signature": "ab" };
    const [{ json }] = await runNode("01-request-notification.json", "Verify signature", [{ json: { headers } }], { raw: null });
    expect(json).toMatchObject({ valid: false, payload: null });
  });

  it("rejects a signature made for another destination", async () => {
    const sent = '{"toolName":"Drill"}';
    const [{ json }] = await verify(sent, sent, "reminder-status");
    expect(json).toMatchObject({ valid: false, reason: "bad signature" });
  });

  it("skips an eventId it has already handled, so a Convex retry is harmless", async () => {
    const workflow = JSON.parse(readFileSync("n8n/workflows/01-request-notification.json", "utf8"));
    const skip = workflow.nodes.find((n: { name: string }) => n.name === "Skip repeats");
    expect(skip.parameters).toMatchObject({ operation: "removeItemsSeenInPreviousExecutions", dedupeValue: "={{ $json.payload.eventId }}" });
    expect(workflow.connections["Signature valid?"].main[0][0].node).toBe("Skip repeats");
    // A skipped event still has to be answered with 200.
    const [{ json }] = await runNode("01-request-notification.json", "Build mock notification", [{ json: {} }]);
    expect(json).toEqual({ duplicate: true });
  });
});

// Each signing node signs for the destination that will check it.
describe("signing purposes", () => {
  const signedFor = (purpose: string, out: Record<string, unknown>, body: string) =>
    expect(out.signature).toBe(createHmac("sha256", SECRET).update(`${out.timestamp}.${purpose}.${body}`).digest("hex"));

  it("signs the overdue list request, the write-back and the failure report", async () => {
    const [list] = await runNode("02-overdue-reminders.json", "Sign request", [{ json: {} }]);
    signedFor("overdue-list", list.json, "");
    const [back] = await runNode("02-overdue-reminders.json", "Send reminder and sign write-back", [{ json: { loanId: "a", idempotencyKey: "a:d" } }]);
    signedFor("reminder-status", back.json, back.json.body as string);
    const [failure] = await runNode("00-error-handler.json", "Sign failure report", [{ json: {} }]);
    signedFor("workflow-failure", failure.json, failure.json.body as string);
  });
});

describe("overdue reminder workflow", () => {
  it("writes back failed when a reminder cannot be sent, without stopping the others", async () => {
    const loan = { toolName: "Drill", endDate: "2026-12-20", daysOverdue: 2 };
    const out = await runNode("02-overdue-reminders.json", "Send reminder and sign write-back", [
      { json: { ...loan, loanId: "a", borrowerEmail: null, idempotencyKey: "a:d" } },
      { json: { ...loan, loanId: "b", borrowerEmail: "b@example.test", idempotencyKey: "b:d" } },
    ]);
    expect(out.map((o) => JSON.parse(o.json.body as string))).toMatchObject([
      { idempotencyKey: "a:d", status: "failed", detail: "Borrower has no email address" },
      { idempotencyKey: "b:d", status: "sent" },
    ]);
  });
});

describe("error workflow", () => {
  const report = async (json: unknown) => {
    const [out] = await runNode("00-error-handler.json", "Sign failure report", [{ json }]);
    return JSON.parse(out.json.body as string) as { idempotencyKey: string; detail: string };
  };
  const workflow = { id: "lendloop-overdue-reminders", name: "LendLoop - Overdue reminders" };

  it("reports the failed node and its message", async () => {
    const failure = { workflow, execution: { id: "7", lastNodeExecuted: "Fetch overdue loans", error: { message: "HTTP 500" } } };
    expect(await report(failure)).toEqual({ idempotencyKey: "execution-7", detail: 'LendLoop - Overdue reminders failed at node "Fetch overdue loans": HTTP 500' });
  });

  it("explains a workflow that could not start, once a day however often n8n retries", async () => {
    // n8n sends `trigger` instead of `execution` when there was no execution to fail.
    const failure = { workflow, trigger: { mode: "trigger", error: { message: "Invalid cron expression" } } };
    const today = new Date().toISOString().slice(0, 10);
    expect(await report(failure)).toEqual({
      idempotencyKey: `start-${workflow.id}-${today}`,
      detail: "LendLoop - Overdue reminders could not start: Invalid cron expression",
    });
  });
});
