"use client";

import { useEffect, useState } from "react";
import { dayKey, todayIso } from "@/convex/lib/dates";

/** Keeps a value read from the clock current on a page left open. */
function useClock(read: () => string): string {
  const [value, setValue] = useState(read);
  useEffect(() => {
    const timer = setInterval(() => setValue(read()), 60_000);
    return () => clearInterval(timer);
  }, [read]);
  return value;
}

/** Today's UTC day. */
export const useToday = () => useClock(todayIso);

/** The `day` argument for queries: see convex/lib/dayArg.ts. */
export const useDayKey = () => useClock(dayKey);
