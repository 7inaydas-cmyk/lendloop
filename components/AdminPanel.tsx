"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useAction } from "@/lib/useAction";
import { useDayKey } from "@/lib/useToday";
import { timeAgo } from "@/lib/format";
import { Badge, Button, ErrorNote, Loading, TrustedBadge } from "./ui";
import { AutomationLine, LoanDates, LoanStatus, WaitingNote } from "./Requests";

export function AdminPanel() {
  const loans = useQuery(api.loans.listAll, { day: useDayKey() });
  const users = useQuery(api.users.listForAdmin);
  const events = useQuery(api.automation.recentEvents);

  return (
    <div className="space-y-8">
      <section>
        <h2 className="mb-2 text-sm font-medium uppercase tracking-wide text-stone-500">People</h2>
        {users === undefined ? <Loading /> : (
          <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white">
            {users.map((u) => <PersonRow key={u.id} person={u} />)}
          </ul>
        )}
      </section>
      <section>
        <h2 className="mb-2 text-sm font-medium uppercase tracking-wide text-stone-500">All loans</h2>
        <ul className="space-y-2">
          {loans?.map((loan) => (
            <li key={loan.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span><strong>{loan.toolName}</strong> · {loan.lenderName} to {loan.borrowerName} · <LoanDates loan={loan} /></span>
                <LoanStatus loan={loan} />
              </div>
              <WaitingNote loan={loan} />
              <AutomationLine loan={loan} />
            </li>
          ))}
        </ul>
        {loans === undefined && <Loading />}
        {loans?.length === 0 && <p className="text-sm text-stone-500">No loans yet.</p>}
      </section>
      <section>
        <h2 className="mb-2 text-sm font-medium uppercase tracking-wide text-stone-500">Recent automation activity</h2>
        <ul className="space-y-1 text-sm">
          {events?.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-2">
              <Badge tone={e.status === "failed" ? "red" : e.status === "sent" ? "green" : "stone"}>{e.status}</Badge>
              <span>{[(e.event ?? e.kind).replaceAll("_", " "), e.toolName].filter(Boolean).join(" · ")}{e.attempt ? ` (attempt ${e.attempt})` : ""}</span>
              <span className="text-stone-500">{timeAgo(e.at)}{e.detail ? ` · ${e.detail}` : ""}</span>
            </li>
          ))}
        </ul>
        {events === undefined && <Loading />}
        {events?.length === 0 && <p className="text-sm text-stone-500">Nothing yet.</p>}
      </section>
    </div>
  );
}

function PersonRow({ person }: { person: { id: Id<"users">; name: string; role: "admin" | "user"; trustedLender: boolean; missingEmail: boolean } }) {
  const setTrusted = useMutation(api.users.setTrustedLender);
  const { run, error, busy } = useAction();
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
      <span>{person.name} {person.role === "admin" && <Badge tone="amber">Admin</Badge>} {person.trustedLender && <TrustedBadge />} {person.missingEmail && <Badge tone="red">No email</Badge>}</span>
      <span>
        <Button tone="light" disabled={busy} onClick={() => run(() => setTrusted({ userId: person.id, trusted: !person.trustedLender }))}>
          {person.trustedLender ? "Remove Trusted Lender" : "Mark Trusted Lender"}
        </Button>
        <ErrorNote message={error} />
      </span>
    </li>
  );
}
