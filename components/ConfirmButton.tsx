"use client";

import { useState } from "react";
import { Button } from "./ui";

/** A button that asks once more, in the page, before it does something final. */
export function ConfirmButton({ label, question, confirmLabel, tone = "danger", disabled, onConfirm }: {
  label: string;
  question: string;
  confirmLabel: string;
  tone?: "light" | "danger";
  disabled?: boolean;
  onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <Button tone={tone} disabled={disabled} onClick={() => setAsking(true)}>{label}</Button>;
  return (
    <span role="group" aria-label={question} className="flex flex-wrap items-center gap-2 text-sm">
      <span>{question}</span>
      <Button tone="danger" disabled={disabled} onClick={() => { setAsking(false); onConfirm(); }}>{confirmLabel}</Button>
      {/* The safe choice takes the focus, so a second Enter cannot confirm by accident. */}
      <Button tone="light" autoFocus onClick={() => setAsking(false)}>Go back</Button>
    </span>
  );
}
