import type { Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { eventValidator } from "../notifications";

/** Every loan status change goes to n8n through here, once the mutation commits. */
export async function notify(ctx: MutationCtx, loanId: Id<"loans">, event: Infer<typeof eventValidator>) {
  await ctx.scheduler.runAfter(0, internal.notifications.send, { loanId, event, attempt: 1, queuedAt: Date.now() });
}
