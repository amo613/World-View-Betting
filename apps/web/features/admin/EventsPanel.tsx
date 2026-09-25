"use client";
// Scheduled events (spec 0017 AC-3): the admin records an announced speech (with its
// announcing link as the reference) and corrects events: a moved start, live,
// finished, cancelled. The engine reacts within a minute: an earlier start halts
// trading, a cancellation ends the market by its cancel rule. Every change is audited.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import type { EventInfo } from "@/features/events/types";
import { EVENT_KINDS } from "@/features/events/types";
import { ConfirmDialog } from "./ConfirmDialog";
import { postAdminAction } from "./client";

const when = (ts: number) =>
  new Date(ts * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const toUnix = (local: string) => Math.floor(new Date(local).getTime() / 1000);
const field = "rounded-control border border-hairline bg-ground px-2 py-1 text-content";

export function EventsPanel() {
  const [events, setEvents] = useState<EventInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    kind: "speech",
    title: "",
    subject: "Donald Trump",
    start: "",
    end: "",
    ref: "",
  });
  const [moveTo, setMoveTo] = useState<Record<string, string>>({});

  const load = () =>
    fetch("/api/events", { cache: "no-store" })
      .then((r) =>
        r.ok ? r.json() : Promise.reject(new Error(`events unavailable (${r.status})`)),
      )
      .then((d: { events: EventInfo[] }) => {
        setEvents(d.events);
        setError(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  useEffect(() => {
    void load();
  }, []);

  const valid = form.title.trim().length >= 3 && form.start !== "" && form.ref.trim().length >= 3;
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="flex flex-col gap-3 text-[12px]">
      <div className="flex flex-col gap-1.5 rounded-control border border-hairline p-2">
        <span className="uppercase tracking-wider text-content-muted">Record an event</span>
        <div className="flex flex-wrap gap-1.5">
          <select value={form.kind} onChange={set("kind")} className={field} aria-label="Kind">
            {EVENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {k.replace("_", " ")}
              </option>
            ))}
          </select>
          <input
            value={form.title}
            onChange={set("title")}
            placeholder="Title (the UN General Assembly speech)"
            className={`${field} flex-1`}
          />
          <input
            value={form.subject}
            onChange={set("subject")}
            placeholder="Speaker"
            className={field}
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="flex items-center gap-1">
            Start{" "}
            <input
              type="datetime-local"
              value={form.start}
              onChange={set("start")}
              className={field}
            />
          </label>
          <label className="flex items-center gap-1">
            End{" "}
            <input type="datetime-local" value={form.end} onChange={set("end")} className={field} />
          </label>
        </div>
        <input
          value={form.ref}
          onChange={set("ref")}
          placeholder="Reference: the announcing link"
          className={field}
        />
        <ConfirmDialog
          trigger={
            <Button variant="primary" disabled={!valid} className="self-start">
              Record
            </Button>
          }
          title="Record this event"
          description="Markets can be created on it; its start sets their trading close."
          confirmLabel="Record"
          onConfirm={async (reason) => {
            await postAdminAction("/api/admin/events", reason, {
              kind: form.kind,
              title: form.title.trim(),
              subject: form.subject.trim() || null,
              startsAt: toUnix(form.start),
              endsAt: form.end ? toUnix(form.end) : null,
              externalRef: form.ref.trim(),
            });
            setForm((f) => ({ ...f, title: "", start: "", end: "", ref: "" }));
            await load();
          }}
        />
      </div>

      {error && <p className="text-no">{error}</p>}
      <ul className="flex flex-col gap-1.5">
        {events?.map((e) => (
          <li key={e.id} className="flex flex-col gap-1 rounded-control border border-hairline p-2">
            <span className="text-content">
              {e.title}{" "}
              <span className="text-content-muted">
                · {e.kind.replace("_", " ")} · {when(e.startsAt)} · {e.status}
              </span>
            </span>
            <div className="flex flex-wrap items-center gap-1">
              <input
                type="datetime-local"
                value={moveTo[e.id] ?? ""}
                onChange={(ev) => setMoveTo((m) => ({ ...m, [e.id]: ev.target.value }))}
                className={field}
                aria-label="New start"
              />
              <ConfirmDialog
                trigger={
                  <Button variant="ghost" disabled={!moveTo[e.id]}>
                    Move the start
                  </Button>
                }
                title="Move the start"
                description="An earlier start halts trading on its markets at once; a start past a market's resolve time ends it by its cancel rule."
                confirmLabel="Move"
                onConfirm={async (reason) => {
                  await postAdminAction(`/api/admin/events/${e.id}`, reason, {
                    startsAt: toUnix(moveTo[e.id]!),
                  });
                  await load();
                }}
              />
              {(["live", "finished", "cancelled", "postponed"] as const).map((status) => (
                <ConfirmDialog
                  key={status}
                  trigger={
                    <Button variant={status === "cancelled" ? "danger" : "ghost"}>{status}</Button>
                  }
                  title={`Mark the event ${status}`}
                  description={
                    status === "cancelled"
                      ? "Its markets end by their cancel rule: resolve No (yes/no) or void with refunds."
                      : status === "live"
                        ? "Trading on its markets stops at once."
                        : "The status is recorded on the event."
                  }
                  confirmLabel="Confirm"
                  danger={status === "cancelled"}
                  onConfirm={async (reason) => {
                    await postAdminAction(`/api/admin/events/${e.id}`, reason, { status });
                    await load();
                  }}
                />
              ))}
            </div>
          </li>
        ))}
        {events?.length === 0 && <li className="text-content-faint">No upcoming events.</li>}
      </ul>
    </div>
  );
}
