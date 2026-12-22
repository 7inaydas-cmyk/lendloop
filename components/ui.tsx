import type { ReactNode } from "react";
import { formatDay } from "@/lib/format";

export function Badge({ children, tone = "stone" }: { children: ReactNode; tone?: "stone" | "green" | "amber" | "red" | "blue" }) {
  const tones = {
    stone: "bg-stone-100 text-stone-700",
    green: "bg-emerald-100 text-emerald-800",
    amber: "bg-amber-100 text-amber-800",
    red: "bg-red-100 text-red-800",
    blue: "bg-sky-100 text-sky-800",
  };
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

export function TrustedBadge() {
  return <Badge tone="blue">Trusted Lender</Badge>;
}

export function AvailabilityBadge({ tool }: { tool: { onLoanUntil: string | null; overdue: boolean } }) {
  if (tool.onLoanUntil === null) return <Badge tone="green">Available</Badge>;
  return tool.overdue ? <Badge tone="red">Overdue</Badge> : <Badge tone="amber">On loan until {formatDay(tool.onLoanUntil)}</Badge>;
}

export function Loading() {
  return <p className="text-sm text-stone-500">Loading...</p>;
}

export function Button({ tone = "dark", ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "dark" | "light" | "danger" }) {
  const tones = {
    dark: "bg-stone-900 text-white hover:bg-stone-700",
    light: "border border-stone-300 bg-white text-stone-800 hover:bg-stone-100",
    danger: "border border-red-300 bg-white text-red-700 hover:bg-red-50",
  };
  return (
    <button
      {...props}
      className={`rounded-md px-3 py-1.5 text-sm font-medium transition disabled:opacity-50 ${tones[tone]} ${props.className ?? ""}`}
    />
  );
}

export function ErrorNote({ message }: { message: string | null }) {
  return message ? <p role="alert" className="mt-2 text-sm text-red-700">{message}</p> : null;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500">{children}</p>;
}

export const inputClass = "w-full rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm";
