"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { CATEGORIES, CONDITIONS } from "@/convex/lib/constants";
import { useAction } from "@/lib/useAction";
import { useDayKey } from "@/lib/useToday";
import { ConfirmButton } from "./ConfirmButton";
import { Badge, Button, Empty, ErrorNote, inputClass } from "./ui";

type Draft = { name: string; category: string; condition: string; description: string };
const blank: Draft = { name: "", category: CATEGORIES[0], condition: "good", description: "" };

export function MyListings() {
  const tools = useQuery(api.tools.listMine, { day: useDayKey() });
  const [editing, setEditing] = useState<Id<"tools"> | "new" | null>(null);

  return (
    <section className="space-y-4">
      <Button onClick={() => setEditing(editing === "new" ? null : "new")}>List a tool</Button>
      {editing === "new" && <ToolForm initial={blank} onDone={() => setEditing(null)} />}
      {tools === undefined ? <p className="text-sm text-stone-500">Loading...</p> : tools.length === 0 ? (
        <Empty>You have not listed anything yet.</Empty>
      ) : (
        <ul className="space-y-3">
          {tools.map((tool) => (
            <li key={tool.id} className="rounded-lg border border-stone-200 bg-white p-4">
              {editing === tool.id ? (
                <ToolForm toolId={tool.id} initial={tool} onDone={() => setEditing(null)} />
              ) : (
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="font-medium">{tool.name} {tool.available ? <Badge tone="green">Available</Badge> : <Badge tone="amber">On loan</Badge>}</h3>
                    <p className="text-sm text-stone-500"><span className="capitalize">{tool.category}</span> · {tool.condition}</p>
                    {tool.description && <p className="mt-1 text-sm">{tool.description}</p>}
                  </div>
                  <div className="flex gap-2">
                    <Button tone="light" onClick={() => setEditing(tool.id)}>Edit</Button>
                    <DeleteButton toolId={tool.id} />
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DeleteButton({ toolId }: { toolId: Id<"tools"> }) {
  const remove = useMutation(api.tools.remove);
  const { run, error, busy } = useAction();
  return (
    <div>
      <ConfirmButton label="Delete" question="Delete this listing?" confirmLabel="Yes, delete" disabled={busy} onConfirm={() => run(() => remove({ toolId }))} />
      <ErrorNote message={error} />
    </div>
  );
}

function ToolForm({ toolId, initial, onDone }: { toolId?: Id<"tools">; initial: Draft; onDone: () => void }) {
  const create = useMutation(api.tools.create);
  const update = useMutation(api.tools.update);
  const [draft, setDraft] = useState<Draft>({ name: initial.name, category: initial.category, condition: initial.condition, description: initial.description });
  const { run, error, busy } = useAction();
  const set = (key: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setDraft({ ...draft, [key]: e.target.value });

  return (
    <form
      className="grid gap-3 rounded-lg border border-stone-200 bg-white p-4 sm:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await run(() => (toolId ? update({ toolId, ...draft }) : create(draft)))) onDone();
      }}
    >
      <label className="text-sm sm:col-span-2">Name<input required minLength={2} maxLength={60} className={inputClass} value={draft.name} onChange={set("name")} /></label>
      <label className="text-sm">Category
        <select className={`${inputClass} capitalize`} value={draft.category} onChange={set("category")}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select>
      </label>
      <label className="text-sm">Condition
        <select className={`${inputClass} capitalize`} value={draft.condition} onChange={set("condition")}>{CONDITIONS.map((c) => <option key={c}>{c}</option>)}</select>
      </label>
      <label className="text-sm sm:col-span-2">Short description<textarea maxLength={280} rows={2} className={inputClass} value={draft.description} onChange={set("description")} /></label>
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" disabled={busy}>{toolId ? "Save" : "List tool"}</Button>
        <Button type="button" tone="light" onClick={onDone}>Cancel</Button>
      </div>
      <div className="sm:col-span-2"><ErrorNote message={error} /></div>
    </form>
  );
}
