import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { getCurrentUser, requireUser } from "./lib/auth";
import { currentLoan } from "./lib/availability";
import { CATEGORIES, CONDITIONS } from "./lib/constants";
import { todayIso } from "./lib/dates";
import { dayArg } from "./lib/dayArg";
import { notify } from "./lib/notify";

const toolFields = {
  name: v.string(),
  category: v.string(),
  condition: v.string(),
  description: v.string(),
};

function cleanFields(input: {
  name: string;
  category: string;
  condition: string;
  description: string;
}) {
  const name = input.name.trim();
  const description = input.description.trim();
  if (name.length < 2 || name.length > 60) throw new ConvexError("Name must be 2 to 60 characters.");
  if (description.length > 280) throw new ConvexError("Description can be at most 280 characters.");
  if (!(CATEGORIES as readonly string[]).includes(input.category)) throw new ConvexError("Unknown category.");
  if (!(CONDITIONS as readonly string[]).includes(input.condition)) throw new ConvexError("Unknown condition.");
  return { name, description, category: input.category, condition: input.condition };
}

/**
 * Public. Returns name and category only: no ids, no owner, no description.
 * Tools that are out on loan right now are left out, before the limit applies.
 */
export const listPublic = query({
  args: dayArg,
  handler: async (ctx) => {
    const today = todayIso();
    const approved = await ctx.db.query("loans").withIndex("by_status", (q) => q.eq("status", "approved")).collect();
    const out = new Set(approved.filter((l) => l.startDate <= today).map((l) => l.toolId));
    const result: { name: string; category: string }[] = [];
    for await (const tool of ctx.db.query("tools").order("desc")) {
      if (out.has(tool._id)) continue;
      result.push({ name: tool.name, category: tool.category });
      if (result.length === 100) break;
    }
    return result;
  },
});

async function present(ctx: Parameters<typeof currentLoan>[0], tool: Doc<"tools">, me: Doc<"users">) {
  const today = todayIso();
  const owner = await ctx.db.get(tool.ownerId);
  const loan = await currentLoan(ctx, tool._id, today);
  return {
    id: tool._id,
    name: tool.name,
    category: tool.category,
    condition: tool.condition,
    description: tool.description,
    ownerName: owner?.name ?? "A neighbour",
    ownerTrusted: owner?.trustedLender ?? false,
    isMine: tool.ownerId === me._id,
    available: loan === null,
    availableFrom: loan ? loan.endDate : null,
    overdue: loan ? loan.endDate < today : false,
  };
}

export const listAll = query({
  args: { ...dayArg, category: v.optional(v.string()) },
  handler: async (ctx, { category }) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const tools = category
      ? await ctx.db.query("tools").withIndex("by_category", (q) => q.eq("category", category)).order("desc").take(200)
      : await ctx.db.query("tools").order("desc").take(200);
    return await Promise.all(tools.map((t) => present(ctx, t, me)));
  },
});

export const listMine = query({
  args: dayArg,
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const tools = await ctx.db.query("tools").withIndex("by_owner", (q) => q.eq("ownerId", me._id)).collect();
    return await Promise.all(tools.map((t) => present(ctx, t, me)));
  },
});

export const create = mutation({
  args: toolFields,
  handler: async (ctx, args) => {
    const me = await requireUser(ctx);
    return await ctx.db.insert("tools", { ownerId: me._id, ...cleanFields(args) });
  },
});

export const update = mutation({
  args: { toolId: v.id("tools"), ...toolFields },
  handler: async (ctx, { toolId, ...fields }) => {
    const me = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool) throw new ConvexError("Listing not found.");
    // Even admins edit only their own listings; they remove, they do not rewrite.
    if (tool.ownerId !== me._id) throw new ConvexError("You can only edit your own listings.");
    await ctx.db.patch(toolId, cleanFields(fields));
  },
});

/**
 * Cancels requests and bookings that can no longer happen, and tells each
 * borrower. The loan that has the tool out stays open, so reminders continue
 * and the lender can still mark it returned.
 */
async function cancelUnstartedLoans(ctx: MutationCtx, toolId: Doc<"tools">["_id"]) {
  const out = await currentLoan(ctx, toolId, todayIso());
  const loans = await ctx.db.query("loans").withIndex("by_tool_status", (q) => q.eq("toolId", toolId)).collect();
  for (const loan of loans) {
    if (loan.status === "pending" || (loan.status === "approved" && loan._id !== out?._id)) {
      await ctx.db.patch(loan._id, { status: "cancelled" });
      await notify(ctx, loan._id, "loan_cancelled");
    }
  }
}

export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, { toolId }) => {
    const me = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool) throw new ConvexError("Listing not found.");
    const isOwner = tool.ownerId === me._id;
    if (!isOwner && me.role !== "admin") throw new ConvexError("You can only delete your own listings.");
    if (isOwner && me.role !== "admin") {
      const out = await currentLoan(ctx, toolId, todayIso());
      if (out) throw new ConvexError("This tool is out on loan. Mark it returned before deleting it.");
    }
    await cancelUnstartedLoans(ctx, toolId);
    await ctx.db.delete(toolId);
  },
});
