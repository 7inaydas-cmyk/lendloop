"use client";

import { useEffect, useState } from "react";
import { todayIso } from "@/convex/lib/dates";

/** Today's UTC day, kept current on a page left open over midnight. */
export function useToday(): string {
  const [today, setToday] = useState(() => todayIso());
  useEffect(() => {
    const timer = setInterval(() => setToday(todayIso()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return today;
}
