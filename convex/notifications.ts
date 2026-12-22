import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalQuery } from "./_generated/server";
import { signPayload } from "./lib/hmac";

const MAX_ATTEMPTS = 4;
// Wait before attempt 2, 3 and 4 (seconds).
const BACKOFF_SECONDS = [5, 30, 120];

export const eventValidator = v.union(
  v.literal("request_created"),
  v.literal("request_approved"),
  v.literal("request_declined"),
  v.literal("loan_returned"),
  v.literal("loan_cancelled"), // cancelled by the lender or by the system; tells the borrower
  v.literal("request_withdrawn"), // the borrower withdrew; tells the lender
);

/**
 * Builds the smallest payload n8n needs to notify one person. No names, no
 * descriptions, no Clerk ids. The recipient is the lender for a new or
 * withdrawn request and the borrower for every other status change.
 */
export const buildPayload = internalQuery({
  args: { loanId: v.id("loans"), event: eventValidator },
  handler: async (ctx, { loanId, event }) => {
    const loan = await ctx.db.get(loanId);
    if (!loan) return null;
    const recipient = await ctx.db.get(event === "request_created" || event === "request_withdrawn" ? loan.ownerId : loan.borrowerId);
    if (!recipient) return null;
    return {
      eventId: `${loanId}:${event}`,
      event,
      loanId: loanId as string,
      toolName: loan.toolName,
      status: loan.status,
      startDate: loan.startDate,
      endDate: loan.endDate,
      recipientId: recipient._id as string,
      recipientEmail: recipient.email ?? null,
    };
  },
});

/** A late retry of these is only worth sending while the loan is still in this state. */
const OVERTAKEN_UNLESS: Record<string, string> = { request_created: "pending", request_approved: "approved" };

/**
 * Scheduled from the mutation that changed the loan. POSTs a signed payload to
 * n8n. On failure it reschedules itself with backoff, and every attempt is
 * logged to automationEvents, so a dead webhook is visible rather than silent.
 */
export const send = internalAction({
  args: { loanId: v.id("loans"), event: eventValidator, attempt: v.number(), queuedAt: v.optional(v.number()) },
  handler: async (ctx, { loanId, event, attempt, queuedAt }) => {
    const log = (status: string, detail?: string) =>
      ctx.runMutation(internal.automation.logNotification, {
        idempotencyKey: `${loanId}:${event}:${attempt}`,
        loanId,
        event,
        status,
        attempt,
        detail,
        queuedAt,
      });

    const url = process.env.N8N_WEBHOOK_URL;
    const secret = process.env.LENDLOOP_SHARED_SECRET;
    if (!url || !secret) {
      await log("skipped", "N8N_WEBHOOK_URL or LENDLOOP_SHARED_SECRET is not set.");
      return;
    }
    const payload = await ctx.runQuery(internal.notifications.buildPayload, { loanId, event });
    if (!payload) {
      await log("skipped", "Loan or recipient no longer exists.");
      return;
    }
    if (attempt > 1 && (OVERTAKEN_UNLESS[event] ?? payload.status) !== payload.status) {
      await log("skipped", "Overtaken by a later change to the loan.");
      return;
    }
    if (!payload.recipientEmail) {
      await log("failed", "The recipient has no email address.");
      return;
    }

    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    let failure: string | null = null;
    let accepted = false;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-lendloop-timestamp": timestamp,
          "x-lendloop-signature": await signPayload(secret, "request-event", timestamp, body),
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      accepted = response.ok;
      if (!response.ok) failure = `n8n answered HTTP ${response.status}`;
      // n8n also answers 200 when the workflow fails before its Respond node.
      else if ((await response.json().catch(() => null))?.ok !== true) failure = "n8n accepted the event but its workflow failed";
    } catch (error) {
      failure = error instanceof Error ? error.message : "Network error";
    }

    if (!failure) {
      await log("sent");
      return;
    }
    // By then n8n has normally stored the event id, and would skip a retry as a repeat.
    if (attempt < MAX_ATTEMPTS && !accepted) {
      await log("retrying", failure);
      await ctx.scheduler.runAfter(BACKOFF_SECONDS[attempt - 1] * 1000, internal.notifications.send, {
        loanId,
        event,
        attempt: attempt + 1,
        queuedAt,
      });
    } else {
      await log("failed", accepted ? failure : `${failure} (gave up after ${MAX_ATTEMPTS} attempts)`);
    }
  },
});
