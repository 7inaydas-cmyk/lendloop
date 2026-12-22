import { expect, it } from "vitest";
import { dayKey } from "../convex/lib/dates";

it("changes at midnight and again ten minutes later, for browsers whose clock runs fast", () => {
  const at = (time: string) => dayKey(Date.parse(`2026-12-23T${time}Z`));
  const before = dayKey(Date.parse("2026-12-22T23:59:00Z"));
  expect(new Set([before, at("00:01:00"), at("00:11:00")]).size).toBe(3);
  expect(at("23:59:00")).toBe(at("00:11:00"));
});
