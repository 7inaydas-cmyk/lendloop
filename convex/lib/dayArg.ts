import { v } from "convex/values";

/**
 * Convex caches a query until its data or arguments change, so one that reads
 * the clock can go stale over midnight. The client sends its UTC day purely to
 * make a new day a new query. Handlers ignore it and use the server's clock.
 */
export const dayArg = { day: v.optional(v.string()) };
