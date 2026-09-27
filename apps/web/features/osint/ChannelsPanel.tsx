"use client";
// The admin Channels tab (spec 0021 AC-1, AC-2, AC-17, AC-21): the OSINT channel list
// with trust, activity and failures (a channel paused by fetch failures shows red), add
// by handle, edit, pause, resume (its reason is prefilled) and remove; below, the
// channels the weekly discovery found, to approve (with changes) or reject. Every
// change is gated, reasoned and audited server side; the engine applies it on its
// next fetch cycle.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/features/admin/ConfirmDialog";
import { postAdminAction } from "@/features/admin/client";
import { cn } from "@/lib/cn";
import type { AdminCandidate, AdminChannel } from "./admin";
import { campLabel } from "./ticker";
import { OSINT_CAMPS, OSINT_CATEGORIES } from "./types";

const field = "rounded-control border border-hairline bg-ground px-2 py-1 text-content";
const ago = (ts: number | null) => {
  if (ts === null) return "never";
  const s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
  if (s < 3_600) return `${Math.max(1, Math.floor(s / 60))} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3_600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
};

interface Draft {
  category: string;
  camp: string;
  bloc: string;
  language: string;
  homeIso: string;
  trustPrior: string;
  minMagnitude: string;
  keywordsAny: string;
  keywordsNone: string;
}

const EMPTY: Draft = {
  category: "news",
  camp: "neutral",
  bloc: "",
  language: "en",
  homeIso: "",
  trustPrior: "0.5",
  minMagnitude: "",
  keywordsAny: "",
  keywordsNone: "",
};

const draftOf = (c: AdminChannel): Draft => ({
  category: c.category,
  camp: c.camp,
  bloc: c.bloc,
  language: c.language,
  homeIso: c.homeIso ?? "",
  trustPrior: String(c.trustPrior),
  minMagnitude: c.filter?.minMagnitude === undefined ? "" : String(c.filter.minMagnitude),
  keywordsAny: (c.filter?.keywordsAny ?? []).join(", "),
  keywordsNone: (c.filter?.keywordsNone ?? []).join(", "),
});

const words = (s: string) =>
  s
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean);

/** The request body of a draft (the server checks every value again). */
const bodyOf = (d: Draft) => ({
  category: d.category,
  camp: d.camp,
  bloc: d.bloc.trim(),
  language: d.language.trim().toLowerCase(),
  homeIso: d.homeIso.trim() || null,
  trustPrior: Number(d.trustPrior),
  filter: {
    minMagnitude: d.minMagnitude.trim() ? Number(d.minMagnitude) : undefined,
    keywordsAny: words(d.keywordsAny),
    keywordsNone: words(d.keywordsNone),
  },
});

function Fields({ d, set }: { d: Draft; set: (d: Draft) => void }) {
  const on = (k: keyof Draft) => (e: { target: { value: string } }) =>
    set({ ...d, [k]: e.target.value });
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-1.5">
        <select
          value={d.category}
          onChange={on("category")}
          className={field}
          aria-label="Category"
        >
          {OSINT_CATEGORIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select value={d.camp} onChange={on("camp")} className={field} aria-label="Camp">
          {OSINT_CAMPS.map((c) => (
            <option key={c} value={c}>
              {campLabel(c)}
            </option>
          ))}
        </select>
        <input
          value={d.bloc}
          onChange={on("bloc")}
          placeholder="Label (Russia official)"
          className={cn(field, "flex-1")}
        />
      </div>
      <div className="flex flex-wrap gap-1.5">
        <input
          value={d.language}
          onChange={on("language")}
          placeholder="Language (en)"
          className={cn(field, "w-24")}
        />
        <input
          value={d.homeIso}
          onChange={on("homeIso")}
          placeholder="Home ISO (UA)"
          className={cn(field, "w-28")}
        />
        <label className="flex items-center gap-1">
          Trust prior
          <input
            value={d.trustPrior}
            onChange={on("trustPrior")}
            inputMode="decimal"
            className={cn(field, "w-16")}
          />
        </label>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <input
          value={d.minMagnitude}
          onChange={on("minMagnitude")}
          placeholder="Min magnitude"
          inputMode="decimal"
          className={cn(field, "w-28")}
        />
        <input
          value={d.keywordsAny}
          onChange={on("keywordsAny")}
          placeholder="Any of these words"
          className={cn(field, "flex-1")}
        />
        <input
          value={d.keywordsNone}
          onChange={on("keywordsNone")}
          placeholder="None of these words"
          className={cn(field, "flex-1")}
        />
      </div>
    </div>
  );
}

export function ChannelsPanel() {
  const [channels, setChannels] = useState<AdminChannel[] | null>(null);
  const [candidates, setCandidates] = useState<AdminCandidate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [handle, setHandle] = useState("");
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [editing, setEditing] = useState<{ id: string; draft: Draft } | null>(null);
  const [approving, setApproving] = useState<Record<string, Draft>>({});

  const load = async () => {
    try {
      const [ch, ca] = await Promise.all([
        fetch("/api/admin/osint/channels", { cache: "no-store" }),
        fetch("/api/admin/osint/candidates", { cache: "no-store" }),
      ]);
      if (!ch.ok) throw new Error(`channels unavailable (${ch.status})`);
      setChannels(((await ch.json()) as { channels: AdminChannel[] }).channels);
      if (ca.ok) setCandidates(((await ca.json()) as { candidates: AdminCandidate[] }).candidates);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const patch = async (id: string, reason: string, body: Record<string, unknown>) => {
    await postAdminAction(`/api/admin/osint/channels/${id}`, reason, body, "PATCH");
    await load();
  };

  const troubled =
    channels?.filter((c) => c.status === "paused" && c.statusReason === "fetch_failures").length ??
    0;

  return (
    <div className="flex flex-col gap-3 text-[12px]">
      <div className="flex flex-col gap-1.5 rounded-control border border-hairline p-2">
        <span className="uppercase tracking-wider text-content-muted">Add a channel</span>
        <input
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          placeholder="Public handle (without @)"
          className={field}
        />
        <Fields d={draft} set={setDraft} />
        <ConfirmDialog
          trigger={
            <Button
              variant="primary"
              disabled={handle.trim().length < 4 || draft.bloc.trim().length < 2}
              className="self-start"
            >
              Add
            </Button>
          }
          title={`Add @${handle.trim().replace(/^@/, "")}`}
          description="The server reads the channel's public preview first; it must exist and have posts."
          confirmLabel="Add"
          onConfirm={async (reason) => {
            await postAdminAction("/api/admin/osint/channels", reason, {
              handle: handle.trim(),
              ...bodyOf(draft),
            });
            setHandle("");
            setDraft(EMPTY);
            await load();
          }}
        />
      </div>

      {error && <p className="text-no">{error}</p>}
      {channels && (
        <p className="text-content-muted">
          {channels.filter((c) => c.status === "active").length} active of {channels.length}
          {troubled > 0 && <span className="text-no"> · {troubled} paused by fetch failures</span>}
        </p>
      )}
      <ul className="flex flex-col gap-1.5">
        {channels?.map((c) => (
          <li
            key={c.id}
            className={cn(
              "flex flex-col gap-1 rounded-control border p-2",
              c.status === "paused" && c.statusReason === "fetch_failures"
                ? "border-no/60"
                : "border-hairline",
              c.status === "removed" && "opacity-60",
            )}
          >
            <div className="flex flex-wrap items-baseline gap-x-2">
              <a
                href={`https://t.me/s/${c.handle}`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-content hover:underline"
              >
                @{c.handle}
              </a>
              {c.verified && <span className="text-signal">verified</span>}
              <span className="text-content-muted">{c.title}</span>
              <span
                className={cn(
                  "ml-auto font-data",
                  c.status === "active"
                    ? "text-yes"
                    : c.status === "paused"
                      ? "text-no"
                      : "text-content-faint",
                )}
              >
                {c.status}
                {c.statusReason ? ` (${c.statusReason.replace("_", " ")})` : ""}
              </span>
            </div>
            <div className="flex flex-wrap gap-x-2 font-data text-[11px] text-content-muted">
              <span>{c.category}</span>
              <span>{campLabel(c.camp)}</span>
              <span>{c.bloc}</span>
              <span>
                {c.language}
                {c.homeIso ? ` · ${c.homeIso}` : ""}
              </span>
              <span>
                trust {c.trust.toFixed(2)} (prior {c.trustPrior.toFixed(2)}, {c.confirmedCount}{" "}
                confirmed, {c.contradictedCount} contradicted)
              </span>
              <span>{c.postsPerDay.toFixed(1)} posts a day</span>
              <span>fetched {ago(c.lastFetchAt)}</span>
              {c.consecutiveFailures > 0 && (
                <span className="text-no">{c.consecutiveFailures} failures</span>
              )}
              {c.filter && <span>filter {JSON.stringify(c.filter)}</span>}
            </div>
            {editing?.id === c.id ? (
              <div className="flex flex-col gap-1.5">
                <Fields d={editing.draft} set={(d) => setEditing({ id: c.id, draft: d })} />
                <div className="flex gap-1">
                  <ConfirmDialog
                    trigger={<Button variant="primary">Save</Button>}
                    title={`Change @${c.handle}`}
                    description="A new trust prior recomputes the learned trust."
                    confirmLabel="Save"
                    onConfirm={async (reason) => {
                      await patch(c.id, reason, bodyOf(editing.draft));
                      setEditing(null);
                    }}
                  />
                  <Button variant="ghost" onClick={() => setEditing(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-1">
                <Button variant="ghost" onClick={() => setEditing({ id: c.id, draft: draftOf(c) })}>
                  Edit
                </Button>
                {c.status === "active" && (
                  <ConfirmDialog
                    trigger={<Button variant="ghost">Pause</Button>}
                    title={`Pause @${c.handle}`}
                    description="The engine stops fetching it on its next cycle."
                    confirmLabel="Pause"
                    onConfirm={(reason) => patch(c.id, reason, { status: "paused" })}
                  />
                )}
                {c.status !== "active" && (
                  <ConfirmDialog
                    trigger={<Button variant="ghost">Resume</Button>}
                    title={`Resume @${c.handle}`}
                    description="Clears the failures and the fetch backoff; the engine fetches it on its next cycle."
                    confirmLabel="Resume"
                    defaultReason={
                      c.statusReason === "fetch_failures"
                        ? "The preview loads again; clearing the fetch failures."
                        : "Resuming the channel after review."
                    }
                    onConfirm={(reason) => patch(c.id, reason, { status: "active" })}
                  />
                )}
                {c.status !== "removed" && (
                  <ConfirmDialog
                    trigger={<Button variant="danger">Remove</Button>}
                    title={`Remove @${c.handle}`}
                    description="It is never fetched again; its posts, events and trust counts stay."
                    confirmLabel="Remove"
                    danger
                    onConfirm={(reason) => patch(c.id, reason, { status: "removed" })}
                  />
                )}
              </div>
            )}
          </li>
        ))}
      </ul>

      <div className="flex flex-col gap-1.5 border-t border-hairline pt-2">
        <span className="uppercase tracking-wider text-content-muted">
          Discovered channels · {candidates.length}
        </span>
        {candidates.length === 0 && (
          <p className="text-content-faint">
            None pending. Discovery runs every Monday from 06:00 UTC.
          </p>
        )}
        {candidates.map((k) => {
          const a = k.assessment ?? {};
          const text = (key: string) => (typeof a[key] === "string" ? (a[key] as string) : "");
          const num = (key: string) => (typeof a[key] === "number" ? (a[key] as number) : null);
          const d: Draft = approving[k.id] ?? {
            ...EMPTY,
            category: text("category") || EMPTY.category,
            camp: text("camp") || EMPTY.camp,
            bloc: text("bloc"),
            language: text("language") || EMPTY.language,
            homeIso: text("homeIso"),
            trustPrior: String(num("suggestedPrior") ?? 0.3),
          };
          return (
            <div
              key={k.id}
              className="flex flex-col gap-1 rounded-control border border-hairline p-2"
            >
              <div className="flex flex-wrap items-baseline gap-x-2">
                <a
                  href={`https://t.me/s/${k.handle}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold text-content hover:underline"
                >
                  @{k.handle}
                </a>
                <span className="text-content-muted">{text("title")}</span>
                <span className="ml-auto font-data text-content-muted">
                  {k.forwardCount} forwards from {Object.keys(k.forwardedBy).length} channels
                </span>
              </div>
              <p className="text-content-muted">{text("notes")}</p>
              <p className="font-data text-[11px] text-content-faint">
                originality {num("originality")?.toFixed(2) ?? "?"} · suggested prior{" "}
                {num("suggestedPrior")?.toFixed(2) ?? "?"} · {num("postsPerDay")?.toFixed(1) ?? "?"}{" "}
                posts a day
              </p>
              <Fields d={d} set={(next) => setApproving((m) => ({ ...m, [k.id]: next }))} />
              <div className="flex gap-1">
                <ConfirmDialog
                  trigger={<Button variant="primary">Approve</Button>}
                  title={`Approve @${k.handle}`}
                  description="Creates an active channel with these values (a removed one is reactivated)."
                  confirmLabel="Approve"
                  onConfirm={async (reason) => {
                    await postAdminAction(`/api/admin/osint/candidates/${k.id}`, reason, {
                      decision: "approve",
                      ...bodyOf(d),
                    });
                    await load();
                  }}
                />
                <ConfirmDialog
                  trigger={<Button variant="danger">Reject</Button>}
                  title={`Reject @${k.handle}`}
                  description="Hidden from discovery for 90 days."
                  confirmLabel="Reject"
                  danger
                  onConfirm={async (reason) => {
                    await postAdminAction(`/api/admin/osint/candidates/${k.id}`, reason, {
                      decision: "reject",
                    });
                    await load();
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
