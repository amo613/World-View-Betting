"use client";
import { useEffect, useState } from "react";
import { Skeleton } from "@/components/hud/states";
import type { ModerationActionRow } from "./types";

const timeOf = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });

/** Every admin action, reviewable after the fact (spec 0015 AC-12): filter by
 * actor, target, and action. Append only by convention on devnet (no row
 * level security yet — a documented follow up, spec 0015). */
export function AuditLog() {
  const [entries, setEntries] = useState<ModerationActionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [actor, setActor] = useState("");

  useEffect(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (actor) params.set("actor", actor);
    fetch(`/api/admin/audit?${params.toString()}`)
      .then((res) => (res.ok ? res.json() : { entries: [] }))
      .then((data: { entries?: ModerationActionRow[] }) => setEntries(data.entries ?? []))
      .catch(() => setEntries([]))
      .finally(() => setLoading(false));
  }, [actor]);

  return (
    <div className="flex flex-col gap-2">
      <input
        value={actor}
        onChange={(e) => setActor(e.target.value)}
        placeholder="Filter by actor user id…"
        className="rounded-control border border-hairline bg-ground px-2 py-1 text-[13px] text-content outline-none focus:border-primary"
      />
      {loading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-full" />
        </div>
      ) : entries.length === 0 ? (
        <p className="py-4 text-center text-[12px] text-content-faint">No matching actions.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className="border-b border-hairline text-left text-content-faint">
                <th className="py-1 pr-2 font-medium">When</th>
                <th className="py-1 pr-2 font-medium">Actor</th>
                <th className="py-1 pr-2 font-medium">Action</th>
                <th className="py-1 pr-2 font-medium">Target</th>
                <th className="py-1 font-medium">Reason</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id} className="border-b border-hairline/50">
                  <td className="py-1 pr-2 whitespace-nowrap text-content-faint">
                    {timeOf(e.createdAt)}
                  </td>
                  <td className="py-1 pr-2 text-content-muted">{e.actorUserId}</td>
                  <td className="py-1 pr-2 text-content">{e.action}</td>
                  <td className="py-1 pr-2 text-content-muted">
                    {e.targetType}
                    {e.targetId ? `:${e.targetId}` : ""}
                  </td>
                  <td className="py-1 text-content-muted">{e.reason ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
