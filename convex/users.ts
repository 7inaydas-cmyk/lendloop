import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { getCurrentUser, requireAdmin } from "./lib/auth";
import { roleValidator } from "./schema";

/** Called by the client after sign-in. Creates the profile with the default role. */
export const store = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("You must be signed in.");
    const existing = await ctx.db
      .query("users")
      .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
      .unique();
    const name = identity.name ?? identity.nickname ?? undefined;
    const email = identity.email ?? undefined;
    if (existing) {
      if (existing.name !== name || existing.email !== email) {
        await ctx.db.patch(existing._id, { name, email });
      }
      return existing._id;
    }
    // Role is always "user" here. Admins are set from the command line only.
    return await ctx.db.insert("users", {
      clerkId: identity.subject,
      role: "user",
      name,
      email,
      trustedLender: false,
    });
  },
});

export const me = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    return {
      id: user._id,
      name: user.name ?? null,
      role: user.role,
      trustedLender: user.trustedLender,
      missingEmail: !user.email, // nothing can be sent to them
    };
  },
});

/** Admin only: every person, so a lender can be marked as trusted. */
export const listForAdmin = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const users = await ctx.db.query("users").collect();
    return users.map((u) => ({
      id: u._id,
      name: u.name ?? u.email ?? "Unnamed",
      role: u.role,
      trustedLender: u.trustedLender,
      missingEmail: !u.email,
    }));
  },
});

export const setTrustedLender = mutation({
  args: { userId: v.id("users"), trusted: v.boolean() },
  handler: async (ctx, { userId, trusted }) => {
    await requireAdmin(ctx);
    const target = await ctx.db.get(userId);
    if (!target) throw new ConvexError("User not found.");
    await ctx.db.patch(userId, { trustedLender: trusted });
  },
});

/**
 * Internal, so it is not callable from any client. Run from a terminal:
 *   npx convex run users:setRole '{"clerkId":"user_abc","role":"admin"}'
 * Creates the profile if the person has not signed in yet.
 */
export const setRole = internalMutation({
  args: { clerkId: v.string(), role: roleValidator },
  handler: async (ctx, { clerkId, role }) => {
    const existing = await ctx.db
      .query("users")
      .withIndex("by_clerk_id", (q) => q.eq("clerkId", clerkId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { role });
      return existing._id;
    }
    return await ctx.db.insert("users", { clerkId, role, trustedLender: false });
  },
});
