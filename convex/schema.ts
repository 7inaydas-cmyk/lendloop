import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const roleValidator = v.union(v.literal("admin"), v.literal("user"));

export const loanStatusValidator = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("declined"),
  v.literal("returned"),
  v.literal("cancelled"),
);

export default defineSchema({
  // One row per person, keyed by the Clerk subject (identity.subject).
  users: defineTable({
    clerkId: v.string(),
    role: roleValidator,
    name: v.optional(v.string()),
    email: v.optional(v.string()),
    trustedLender: v.boolean(),
  }).index("by_clerk_id", ["clerkId"]),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: v.string(),
    condition: v.string(),
    description: v.string(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_category", ["category"]),

  // Dates are calendar days in YYYY-MM-DD (UTC), both ends inclusive.
  loans: defineTable({
    toolId: v.id("tools"),
    toolName: v.string(), // snapshot, so history survives a deleted listing
    ownerId: v.id("users"),
    borrowerId: v.id("users"),
    startDate: v.string(),
    endDate: v.string(),
    status: loanStatusValidator,
    // The tool came back after this booking had begun. Set until the lender
    // confirms the handover or cancels.
    awaitingHandover: v.optional(v.boolean()),
  })
    .index("by_tool_status", ["toolId", "status"])
    .index("by_owner", ["ownerId"])
    .index("by_borrower", ["borrowerId"])
    .index("by_owner_status", ["ownerId", "status"])
    .index("by_borrower_status", ["borrowerId", "status"])
    .index("by_status", ["status"]),

  // Audit trail of everything the automation layer did or tried to do.
  automationEvents: defineTable({
    kind: v.union(
      v.literal("notification"),
      v.literal("reminder"),
      v.literal("workflow_failure"),
    ),
    status: v.string(), // sent | retrying | failed | skipped
    loanId: v.optional(v.id("loans")),
    idempotencyKey: v.string(),
    event: v.optional(v.string()), // notifications: what happened, e.g. request_created
    detail: v.optional(v.string()),
    attempt: v.optional(v.number()),
    queuedAt: v.optional(v.number()), // notifications: when the event was first sent
    sentAt: v.optional(v.number()), // reminders: when a failed one was sent after all
  })
    .index("by_key", ["idempotencyKey"])
    .index("by_loan_kind", ["loanId", "kind"]),
});
