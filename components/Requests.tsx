"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useAction } from "@/lib/useAction";
import { useDayKey } from "@/lib/useToday";
import { formatDay, timeAgo } from "@/lib/format";
import { ConfirmButton } from "./ConfirmButton";
import { Badge, Button, Empty, ErrorNote, TrustedBadge } from "./ui";

export type LoanView = FunctionReturnType<typeof api.loans.listMine>[number];

const statusTone = { pending: "amber", approved: "green", declined: "red", returned: "stone", cancelled: "stone" } as const;

export function LoanStatus({ loan }: { loan: LoanView }) {
  if (loan.state === "overdue") return <Badge tone="red">Overdue</Badge>;
  if (loan.state === "waiting" || loan.state === "handover") return <Badge tone="amber">Waiting</Badge>;
  return <Badge tone={statusTone[loan.status]}>{loan.status}</Badge>;
}

/** The bonus line: recent automation activity on the loan. */
export function AutomationLine({ loan }: { loan: LoanView }) {
  const parts: string[] = [];
  if (loan.lastReminderAt) parts.push(`Reminder sent ${timeAgo(loan.lastReminderAt)}`);
  if (loan.reminderFailed && loan.status === "approved") parts.push("Reminder could not be sent");
  if (loan.notificationStatus === "failed") parts.push("Notification could not be delivered");
  if (parts.length === 0) return null;
  return <p className="mt-1 text-xs text-stone-500">{parts.join(" · ")}</p>;
}

/** Why a booking is held up. Lenders are asked to settle it; others are told. */
export function WaitingNote({ loan, forLender = false }: { loan: LoanView; forLender?: boolean }) {
  if (loan.state !== "waiting" && loan.state !== "handover") return null;
  const text = loan.state === "waiting"
    ? "The tool has not come back from an earlier loan yet."
    : forLender
      ? loan.can.confirmHandover
        ? `The tool came back late. Did ${loan.borrowerName} get it after that?`
        : `The tool came back late, and a later booking has started. Mark this one returned if ${loan.borrowerName} had the tool, or cancel it if not.`
      : "The tool came back late. The lender has not said it was handed over.";
  return <p className="mt-1 text-sm text-amber-800">{text}</p>;
}

export function LoanDates({ loan }: { loan: LoanView }) {
  return <>{formatDay(loan.startDate)} to {formatDay(loan.endDate)}</>;
}

export function MyRequests() {
  const loans = useQuery(api.loans.listMine, { day: useDayKey() });
  if (loans === undefined) return <p className="text-sm text-stone-500">Loading...</p>;
  if (loans.length === 0) return <Empty>You have not asked to borrow anything yet.</Empty>;
  return (
    <ul className="space-y-3">
      {loans.map((loan) => <OwnRow key={loan.id} loan={loan} />)}
    </ul>
  );
}

function OwnRow({ loan }: { loan: LoanView }) {
  const cancel = useMutation(api.loans.cancel);
  const { run, error, busy } = useAction();
  return (
    <li className="rounded-lg border border-stone-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-medium">{loan.toolName}</h3>
          <p className="text-sm text-stone-500"><LoanDates loan={loan} /> · from {loan.lenderName} {loan.lenderTrusted && <TrustedBadge />}</p>
        </div>
        <div className="flex items-center gap-2">
          <LoanStatus loan={loan} />
          {loan.can.cancel && loan.state === "pending" && (
            <Button tone="light" disabled={busy} onClick={() => run(() => cancel({ loanId: loan.id }))}>Cancel request</Button>
          )}
          {loan.can.cancel && loan.state !== "pending" && (
            <ConfirmButton tone="light" label="Cancel booking" question="Cancel this booking?" confirmLabel="Yes, cancel" disabled={busy} onConfirm={() => run(() => cancel({ loanId: loan.id }))} />
          )}
        </div>
      </div>
      <WaitingNote loan={loan} />
      <AutomationLine loan={loan} />
      <ErrorNote message={error} />
    </li>
  );
}

export function IncomingRequests() {
  const loans = useQuery(api.loans.listIncoming, { day: useDayKey() });
  if (loans === undefined) return <p className="text-sm text-stone-500">Loading...</p>;
  if (loans.length === 0) return <Empty>No one has asked to borrow your tools yet.</Empty>;
  return (
    <ul className="space-y-3">
      {loans.map((loan) => <IncomingRow key={loan.id} loan={loan} />)}
    </ul>
  );
}

function IncomingRow({ loan }: { loan: LoanView }) {
  const respond = useMutation(api.loans.respond);
  const markReturned = useMutation(api.loans.markReturned);
  const confirmHandover = useMutation(api.loans.confirmHandover);
  const cancel = useMutation(api.loans.cancel);
  const { run, error, busy } = useAction();
  return (
    <li className="rounded-lg border border-stone-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-medium">{loan.toolName}</h3>
          <p className="text-sm text-stone-500">{loan.borrowerName} · <LoanDates loan={loan} /></p>
        </div>
        <div className="flex items-center gap-2">
          <LoanStatus loan={loan} />
          {loan.can.approve && (
            <Button disabled={busy} onClick={() => run(() => respond({ loanId: loan.id, decision: "approve" }))}>Approve</Button>
          )}
          {loan.can.decline && (
            <Button tone="light" disabled={busy} onClick={() => run(() => respond({ loanId: loan.id, decision: "decline" }))}>Decline</Button>
          )}
          {loan.can.confirmHandover && (
            <Button tone="light" disabled={busy} onClick={() => run(() => confirmHandover({ loanId: loan.id }))}>Handed over</Button>
          )}
          {loan.can.markReturned && (
            <Button tone="light" disabled={busy} onClick={() => run(() => markReturned({ loanId: loan.id }))}>Mark returned</Button>
          )}
          {loan.can.cancel && (
            <ConfirmButton
              label="Cancel booking"
              question="Cancel it? Only if you have not handed the tool over."
              confirmLabel="Yes, cancel"
              disabled={busy}
              onConfirm={() => run(() => cancel({ loanId: loan.id }))}
            />
          )}
        </div>
      </div>
      <WaitingNote loan={loan} forLender />
      {loan.whyNotApprove && <p className="mt-1 text-sm text-amber-800">{loan.whyNotApprove}</p>}
      <AutomationLine loan={loan} />
      <ErrorNote message={error} />
    </li>
  );
}
