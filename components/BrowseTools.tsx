"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { CATEGORIES } from "@/convex/lib/constants";
import { useAction } from "@/lib/useAction";
import { useDayKey, useToday } from "@/lib/useToday";
import { formatDay } from "@/lib/format";
import { ConfirmButton } from "./ConfirmButton";
import { Badge, Button, Empty, ErrorNote, TrustedBadge, inputClass } from "./ui";

export function BrowseTools({ isAdmin }: { isAdmin: boolean }) {
  const [category, setCategory] = useState("");
  const day = useDayKey();
  const tools = useQuery(api.tools.listAll, { day, category: category || undefined });
  const [requesting, setRequesting] = useState<string | null>(null);
  const [requested, setRequested] = useState<string | null>(null);

  return (
    <section>
      <div className="mb-4 flex items-center gap-2">
        <label htmlFor="category" className="text-sm text-stone-600">Category</label>
        <select id="category" className={`${inputClass} w-auto capitalize`} value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      {tools === undefined ? <p className="text-sm text-stone-500">Loading...</p> : tools.length === 0 ? (
        <Empty>No tools here yet. List one from My listings.</Empty>
      ) : (
        <ul className="space-y-3">
          {tools.map((tool) => (
            <li key={tool.id} className="rounded-lg border border-stone-200 bg-white p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="font-medium">{tool.name}</h3>
                  <p className="text-sm text-stone-500">
                    <span className="capitalize">{tool.category}</span> · {tool.condition} · from {tool.isMine ? "you" : tool.ownerName}{" "}
                    {tool.ownerTrusted && <TrustedBadge />}
                  </p>
                  {tool.description && <p className="mt-1 text-sm text-stone-700">{tool.description}</p>}
                </div>
                <div className="flex items-center gap-2">
                  {tool.available ? <Badge tone="green">Available</Badge> : (
                    <Badge tone={tool.overdue ? "red" : "amber"}>{tool.overdue ? "Overdue" : `On loan until ${formatDay(tool.onLoanUntil!)}`}</Badge>
                  )}
                  {!tool.isMine && <Button tone="light" onClick={() => { setRequesting(requesting === tool.id ? null : tool.id); setRequested(null); }}>Request</Button>}
                  {isAdmin && <AdminRemove toolId={tool.id} />}
                </div>
              </div>
              {requesting === tool.id && (
                <RequestForm
                  toolId={tool.id}
                  firstDay={tool.firstFreeDay}
                  booked={tool.booked}
                  onDone={() => { setRequesting(null); setRequested(tool.id); }}
                />
              )}
              {requested === tool.id && <p role="status" className="mt-2 text-sm text-emerald-800">Request sent. Follow it under My requests.</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AdminRemove({ toolId }: { toolId: Id<"tools"> }) {
  const remove = useMutation(api.tools.remove);
  const { run, error, busy } = useAction();
  return (
    <>
      <ConfirmButton label="Remove" question="Remove this listing for everyone?" confirmLabel="Yes, remove" disabled={busy} onConfirm={() => run(() => remove({ toolId }))} />
      <ErrorNote message={error} />
    </>
  );
}

type Range = { startDate: string; endDate: string };

function RequestForm({ toolId, firstDay, booked, onDone }: { toolId: Id<"tools">; firstDay: string; booked: Range[]; onDone: () => void }) {
  const request = useMutation(api.loans.request);
  const today = useToday();
  const [start, setStart] = useState(firstDay);
  const [end, setEnd] = useState(firstDay);
  const { run, error, busy } = useAction();

  function changeStart(day: string) {
    setStart(day);
    if (end < day) setEnd(day);
  }

  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-3 border-t border-stone-100 pt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await run(() => request({ toolId, startDate: start, endDate: end }))) onDone();
      }}
    >
      <label className="text-sm">From<input type="date" required min={today} className={inputClass} value={start} onChange={(e) => changeStart(e.target.value)} /></label>
      <label className="text-sm">To<input type="date" required min={start} className={inputClass} value={end} onChange={(e) => setEnd(e.target.value)} /></label>
      <Button type="submit" disabled={busy}>Send request</Button>
      {booked.length > 0 && (
        <p className="w-full text-sm text-stone-500">Already booked: {booked.map((b) => `${formatDay(b.startDate)} to ${formatDay(b.endDate)}`).join(", ")}</p>
      )}
      <ErrorNote message={error} />
    </form>
  );
}
