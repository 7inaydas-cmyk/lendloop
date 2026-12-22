import { ConvexError } from "convex/values";
import { MAX_LOAN_DAYS } from "./constants";

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function todayIso(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * Changes at midnight UTC and again ten minutes later. The second change
 * catches a browser whose clock reached midnight before the server's did.
 */
export function dayKey(nowMs: number = Date.now()): string {
  return `${todayIso(nowMs)}/${todayIso(nowMs - 10 * 60_000)}`;
}

function parseDay(value: string): number | null {
  if (!ISO_DAY.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(ms)) return null;
  // Reject rollovers such as 2026-02-31.
  return new Date(ms).toISOString().slice(0, 10) === value ? ms : null;
}

/** Throws a user-readable error when the range is not acceptable. */
export function validateRange(start: string, end: string, today: string): void {
  const s = parseDay(start);
  const e = parseDay(end);
  if (s === null || e === null) throw new ConvexError("Dates must be real days in YYYY-MM-DD format.");
  if (start < today) throw new ConvexError("The start date cannot be in the past.");
  if (end < start) throw new ConvexError("The end date cannot be before the start date.");
  const days = (e - s) / 86_400_000 + 1;
  if (days > MAX_LOAN_DAYS) throw new ConvexError(`A loan can be at most ${MAX_LOAN_DAYS} days.`);
}

/** Inclusive ranges overlap when each starts on or before the other ends. */
export function rangesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 86_400_000);
}

export function addDays(iso: string, days: number): string {
  return todayIso(Date.parse(iso) + days * 86_400_000);
}
