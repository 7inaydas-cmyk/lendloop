"use client";

import { useState } from "react";
import { Badge, TrustedBadge } from "./ui";
import { BrowseTools } from "./BrowseTools";
import { MyListings } from "./MyListings";
import { MyRequests, IncomingRequests } from "./Requests";
import { AdminPanel } from "./AdminPanel";

export type Me = { id: string; name: string | null; role: "admin" | "user"; trustedLender: boolean; missingEmail: boolean };

const TABS = [
  { id: "browse", label: "All tools" },
  { id: "listings", label: "My listings" },
  { id: "requests", label: "My requests" },
  { id: "incoming", label: "Incoming requests" },
] as const;

type TabId = (typeof TABS)[number]["id"] | "admin";

export function AppShell({ me }: { me: Me }) {
  const [tab, setTab] = useState<TabId>("browse");
  const tabs: { id: TabId; label: string }[] = [...TABS, ...(me.role === "admin" ? [{ id: "admin" as const, label: "Admin" }] : [])];

  return (
    <main>
      <p className="mb-4 flex items-center gap-2 text-sm text-stone-600">
        Signed in as {me.name ?? "neighbour"}
        {me.role === "admin" && <Badge tone="amber">Admin</Badge>}
        {me.trustedLender && <TrustedBadge />}
      </p>
      {me.missingEmail && (
        <p role="alert" className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          We have no email address for you, so notifications and reminders cannot reach you. Please tell your LendLoop administrator.
        </p>
      )}
      <nav className="mb-6 flex flex-wrap gap-1 border-b border-stone-200" aria-label="Sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            aria-current={tab === t.id ? "page" : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
              tab === t.id ? "border-stone-900 text-stone-900" : "border-transparent text-stone-500 hover:text-stone-800"
            }`}
          >
            {t.label}
          </button>
        ))}
      </nav>
      {tab === "browse" && <BrowseTools isAdmin={me.role === "admin"} />}
      {tab === "listings" && <MyListings />}
      {tab === "requests" && <MyRequests />}
      {tab === "incoming" && <IncomingRequests />}
      {tab === "admin" && me.role === "admin" && <AdminPanel />}
    </main>
  );
}
