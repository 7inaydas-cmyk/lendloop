import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { SIGNATURE_TOLERANCE_SECONDS } from "./lib/constants";
import { verifySignature, type Purpose } from "./lib/hmac";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

/** Reads the body once and checks signature, destination, timestamp window and secret. */
async function authenticate(request: Request, purpose: Purpose): Promise<{ body: string } | Response> {
  const body = await request.text();
  const result = await verifySignature({
    secret: process.env.LENDLOOP_SHARED_SECRET,
    purpose,
    timestamp: request.headers.get("x-lendloop-timestamp"),
    signature: request.headers.get("x-lendloop-signature"),
    body,
    nowMs: Date.now(),
    toleranceSeconds: SIGNATURE_TOLERANCE_SECONDS,
  });
  // One generic answer, so the response does not help an attacker.
  if (!result.ok) return json({ error: "unauthorised" }, 401);
  return { body };
}

function parseObject(body: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(body);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const key = (value: unknown) =>
  typeof value === "string" && value.length > 0 && value.length <= 120 ? value : null;

const http = httpRouter();

http.route({
  path: "/n8n/overdue",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticate(request, "overdue-list");
    if (auth instanceof Response) return auth;
    const loans = await ctx.runQuery(internal.automation.overdueLoans, {});
    return json({ loans });
  }),
});

http.route({
  path: "/n8n/reminder-status",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticate(request, "reminder-status");
    if (auth instanceof Response) return auth;
    const data = parseObject(auth.body);
    const idempotencyKey = key(data?.idempotencyKey);
    const loanId = key(data?.loanId);
    const status = data?.status;
    if (!data || !idempotencyKey || !loanId || (status !== "sent" && status !== "failed")) {
      return json({ error: "invalid body" }, 400);
    }
    try {
      const detail = typeof data.detail === "string" ? data.detail : undefined;
      const result = await ctx.runMutation(internal.automation.recordReminder, { idempotencyKey, loanId, status, detail });
      return json(result);
    } catch {
      return json({ error: "unknown loan" }, 404);
    }
  }),
});

http.route({
  path: "/n8n/workflow-failure",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticate(request, "workflow-failure");
    if (auth instanceof Response) return auth;
    const data = parseObject(auth.body);
    const idempotencyKey = key(data?.idempotencyKey);
    if (!data || !idempotencyKey || typeof data.detail !== "string") return json({ error: "invalid body" }, 400);
    return json(await ctx.runMutation(internal.automation.recordWorkflowFailure, { idempotencyKey, detail: data.detail }));
  }),
});

export default http;
