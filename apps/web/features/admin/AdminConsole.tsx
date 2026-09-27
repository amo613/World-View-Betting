"use client";
import { useState } from "react";
import { Panel } from "@/components/ui/Panel";
import { cn } from "@/lib/cn";
import { AuditLog } from "./AuditLog";
import { EventsPanel } from "./EventsPanel";
import { MarketBrowser } from "./MarketBrowser";
import { ReportQueue } from "./ReportQueue";
import { ResolutionQueue } from "./ResolutionQueue";
import { TreasuryPanel } from "./TreasuryPanel";
import { ProtectionPanel } from "./protection/ProtectionPanel";
import { ChannelsPanel } from "@/features/osint/ChannelsPanel";

type Tab =
  "markets" | "queues" | "resolution" | "events" | "channels" | "audit" | "treasury" | "protection";

const TABS: { id: Tab; label: string }[] = [
  { id: "markets", label: "Markets" },
  { id: "queues", label: "Queues" },
  { id: "resolution", label: "Disputes" },
  { id: "events", label: "Events" },
  { id: "channels", label: "Channels" },
  { id: "audit", label: "Audit" },
  { id: "treasury", label: "Treasury" },
  { id: "protection", label: "Protection" },
];

/** The admin console (spec 0015): the human in the loop for the roughly 1-3%
 * that is not automatic. Every action here is server-gated on `users.is_admin`
 * (AC-1, AC-11) — this component never decides who may act, it only renders
 * what the gated API returns (or degrades to sample data while signed out or
 * before a database is wired). The parent mounts this into `PanelHost`. */
export function AdminConsole() {
  const [tab, setTab] = useState<Tab>("markets");

  return (
    <div className="flex flex-col gap-3">
      <nav
        className="flex rounded-control border border-hairline p-0.5"
        aria-label="Admin console sections"
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            aria-pressed={tab === t.id}
            className={cn(
              "flex-1 rounded-[calc(var(--radius-control)-2px)] px-3 py-1.5 text-[13px] transition-colors",
              tab === t.id
                ? "bg-surface-raised text-content"
                : "text-content-muted hover:text-content",
            )}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <Panel title={TABS.find((t) => t.id === tab)?.label}>
        {tab === "markets" && <MarketBrowser />}
        {tab === "queues" && <ReportQueue />}
        {tab === "resolution" && <ResolutionQueue />}
        {tab === "events" && <EventsPanel />}
        {tab === "channels" && <ChannelsPanel />}
        {tab === "audit" && <AuditLog />}
        {tab === "treasury" && <TreasuryPanel />}
        {tab === "protection" && <ProtectionPanel />}
      </Panel>
    </div>
  );
}
