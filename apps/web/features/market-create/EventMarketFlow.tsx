"use client";
// Create an event market (spec 0017 AC-1): the event templates with typed fields
// only, the exact question and rules the server will store, and the day, deadline or
// scheduled event the market rides on. The server validates again (oracle.ts
// validateCreate, events.ts validateEvent); the engine opens the pool and its agent
// resolves it by proposal.
import * as Dialog from "@radix-ui/react-dialog";
import type { EventPreset } from "./presets";
import { X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import type { EventInfo } from "@/features/events/types";
import { EVENT_TEMPLATES, validateEvent, type EventTemplateId } from "./events";
import { FreeFormFlow } from "./FreeFormFlow";
import {
  ORACLE_TEMPLATES,
  easternDayLabel,
  validateCreate,
  type CreateInput,
  type Validation,
} from "./oracle";
import { backgroundFetch } from "@/features/protection/backoff";

type OwnTemplateId = "truth_posts" | "mention_count";
type TemplateId = OwnTemplateId | EventTemplateId;
/** The free form question (spec 0017 AC-4) sits beside the templates. */
const FREE_FORM = "free_form";

/** The templates offered here, in the order shown. */
const TEMPLATES: { id: TemplateId; title: string }[] = [
  { id: "truth_posts", title: "Trump's Truth Social posts" },
  { id: "mention_count", title: "Words in a speech" },
  ...(Object.keys(EVENT_TEMPLATES) as EventTemplateId[]).map((id) => ({
    id,
    title: EVENT_TEMPLATES[id].title,
  })),
];

/** What the create route takes (features/market-create/db.ts CreateRequest). */
export type EventCreateBody = Pick<
  CreateInput,
  "name" | "latitude" | "longitude" | "threshold" | "horizonSecs" | "eventId" | "word"
> & {
  template: TemplateId;
  values?: Record<string, string>;
  horizonDays?: number;
};

const isOwn = (id: TemplateId): id is OwnTemplateId =>
  id === "truth_posts" || id === "mention_count";
const nowSecs = () => Math.floor(Date.now() / 1000);
const when = (ts: number) =>
  new Date(ts * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const field =
  "rounded-control border border-hairline bg-ground px-3 py-2 text-content outline-none focus:border-primary";
const chip = (on: boolean) =>
  cn(
    "rounded-control border px-3 py-1.5 transition-colors",
    on
      ? "border-primary bg-surface-raised text-content"
      : "border-hairline text-content-muted hover:bg-surface-raised",
  );
const label = "text-[12px] uppercase tracking-wider text-content-muted";

/** The scheduled event kind a template picks from, if any. */
function eventKindOf(id: TemplateId): "speech" | "match" | "data_release" | null {
  if (id === "mention_count") return "speech";
  if (id === "truth_posts") return null;
  return EVENT_TEMPLATES[id].eventKind ?? null;
}

/** A template's first choice per choice field, so a fresh pick is already valid where it can be. */
function defaultsOf(id: TemplateId): Record<string, string> {
  if (isOwn(id)) return {};
  const values: Record<string, string> = {};
  for (const f of EVENT_TEMPLATES[id].fields)
    if (f.type === "choice" && f.options?.[0]) values[f.key] = f.options[0].value;
  return values;
}

export function EventMarketFlow({
  open,
  onOpenChange,
  onSubmit,
  requireSignIn,
  onPublished,
  preset = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (body: EventCreateBody) => void;
  requireSignIn: () => boolean;
  onPublished: (marketId: string) => void;
  /** Opened from a map point: its template, prefilled (spec 0019 AC-18). */
  preset?: EventPreset | null;
}) {
  const [freeForm, setFreeForm] = useState(false);
  const [templateId, setTemplateId] = useState<TemplateId>("truth_posts");
  const [threshold, setThreshold] = useState(ORACLE_TEMPLATES.truth_posts.defaultThreshold);
  const [horizonSecs, setHorizonSecs] = useState(ORACLE_TEMPLATES.truth_posts.horizonsSecs[0] ?? 0);
  const [horizonDays, setHorizonDays] = useState<number | undefined>(undefined);
  const [values, setValues] = useState<Record<string, string>>({});
  const [word, setWord] = useState("");
  const [showRules, setShowRules] = useState(false);
  // Upcoming scheduled events per kind (speeches, matches, data releases; spec 0017 AC-3).
  const [events, setEvents] = useState<Partial<Record<string, EventInfo[]>>>({});
  const [eventId, setEventId] = useState("");

  // A map preset picks its template and fills it once per opening.
  useEffect(() => {
    if (!open || !preset) return;
    setFreeForm(false);
    setTemplateId(preset.template);
    setShowRules(false);
    setEventId("");
    setValues({ ...defaultsOf(preset.template), ...preset.values });
    setHorizonDays(EVENT_TEMPLATES[preset.template].horizonsDays?.[0]);
  }, [open, preset]);

  const eventKind = eventKindOf(templateId);
  useEffect(() => {
    if (!open || !eventKind || events[eventKind]) return;
    backgroundFetch(`/api/events?kind=${eventKind}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { events: [] }))
      .then((d: { events?: EventInfo[] }) =>
        setEvents((m) => ({ ...m, [eventKind]: d.events ?? [] })),
      )
      .catch(() => setEvents((m) => ({ ...m, [eventKind]: [] })));
  }, [open, eventKind, events]);
  const list = eventKind ? events[eventKind] : undefined;
  const event = list?.find((e) => e.id === eventId) ?? list?.[0] ?? null;

  const pick = (id: TemplateId) => {
    setFreeForm(false);
    setTemplateId(id);
    setShowRules(false);
    setEventId("");
    setValues(defaultsOf(id));
    if (isOwn(id)) {
      setThreshold(ORACLE_TEMPLATES[id].defaultThreshold);
      setHorizonSecs(ORACLE_TEMPLATES[id].horizonsSecs[0] ?? 0);
    } else setHorizonDays(EVENT_TEMPLATES[id].horizonsDays?.[0]);
  };

  // The very validation the server runs: the question, rules and window shown are the stored ones.
  let v: Validation;
  let body: EventCreateBody;
  if (isOwn(templateId)) {
    const t = ORACLE_TEMPLATES[templateId];
    const input: CreateInput = {
      template: templateId,
      name: t.place?.name ?? event?.title ?? "",
      latitude: t.place?.latitude ?? event?.latitude ?? 38.8977,
      longitude: t.place?.longitude ?? event?.longitude ?? -77.0365,
      threshold,
      horizonSecs,
      eventId: eventKind ? event?.id : undefined,
      word: eventKind ? word : undefined,
    };
    v = validateCreate(input, nowSecs(), null, event);
    body = { ...input, template: templateId };
  } else {
    const eventRef = eventKind ? event : null;
    v = validateEvent(
      { template: templateId, values, horizonDays, eventId: eventRef?.id },
      nowSecs(),
      eventRef,
    );
    // The server places the market and builds its question; these are only the typed inputs.
    body = {
      template: templateId,
      name: v.ok ? v.question : "",
      latitude: 0,
      longitude: 0,
      threshold: 0,
      horizonSecs: 0,
      values,
      horizonDays,
      eventId: eventRef?.id,
    };
  }
  const own = isOwn(templateId) ? ORACLE_TEMPLATES[templateId] : null;
  const eventTemplate = isOwn(templateId) ? null : EVENT_TEMPLATES[templateId];
  const bounds = own?.bounds(null) ?? null;
  const dayChip = (secs: number) => {
    const w = own?.window?.(
      { ...(body as CreateInput), template: templateId as OwnTemplateId, horizonSecs: secs },
      nowSecs(),
    );
    const name = secs === 0 ? "Today" : secs === 86_400 ? "Tomorrow" : "Day after";
    return w ? `${name} · ${easternDayLabel(w.start)}` : name;
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(520px,94vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-panel border border-hairline bg-surface p-4 font-data text-[13px] text-content shadow-xl">
          <div className="mb-3 flex items-center justify-between">
            <Dialog.Title className="text-[15px] font-semibold">
              Create an event market
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                aria-label="Close"
                className="rounded-control p-1 text-content-muted hover:bg-surface-raised hover:text-content"
              >
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">
            Pick an event, fill in the typed fields and create the market.
          </Dialog.Description>

          <div className="mb-3 flex flex-wrap gap-1">
            {TEMPLATES.map((t) => (
              <button
                key={t.id}
                onClick={() => pick(t.id)}
                className={chip(!freeForm && t.id === templateId)}
              >
                {t.title}
              </button>
            ))}
            <button key={FREE_FORM} onClick={() => setFreeForm(true)} className={chip(freeForm)}>
              Your own question
            </button>
          </div>

          {freeForm ? (
            <FreeFormFlow requireSignIn={requireSignIn} onPublished={onPublished} />
          ) : (
            <>
              <p className="mb-3 rounded-control border border-hairline bg-ground p-2 text-content">
                {v.ok ? v.question : v.error}
                {v.ok && (
                  <span className="mt-1 block text-[12px] text-content-muted">
                    {v.outcomes.join(" · ")}
                  </span>
                )}
              </p>

              {eventKind && (
                <label className="mb-3 flex flex-col gap-1">
                  <span className={label}>
                    {eventKind === "speech"
                      ? "Speech"
                      : eventKind === "match"
                        ? "Match"
                        : "Release"}
                  </span>
                  {list === undefined ? (
                    <span className="text-[12px] text-content-faint">
                      Loading the upcoming events…
                    </span>
                  ) : list.length === 0 ? (
                    <span className="text-[12px] text-content-faint">
                      Nothing upcoming is scheduled yet.
                    </span>
                  ) : (
                    <select
                      value={event?.id ?? ""}
                      onChange={(e) => setEventId(e.target.value)}
                      className={field}
                    >
                      {list.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.title} · {when(e.startsAt)}
                        </option>
                      ))}
                    </select>
                  )}
                </label>
              )}

              {templateId === "mention_count" && (
                <label className="mb-3 flex flex-col gap-1">
                  <span className={label}>Word or phrase</span>
                  <input
                    value={word}
                    onChange={(e) => setWord(e.target.value)}
                    maxLength={40}
                    placeholder="Iran"
                    className={field}
                  />
                </label>
              )}

              {bounds && (
                <label className="mb-3 flex flex-col gap-1">
                  <span className={cn(label, "flex items-center justify-between")}>
                    {templateId === "mention_count"
                      ? "At least this many times"
                      : "At least this many posts"}
                    <span className="text-content">{threshold}</span>
                  </span>
                  <input
                    type="number"
                    min={bounds.min}
                    max={bounds.max}
                    step={bounds.step}
                    value={threshold}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      if (Number.isFinite(n)) setThreshold(n);
                    }}
                    className={field}
                  />
                </label>
              )}

              {eventTemplate?.fields
                .filter((f) => f.type !== "hidden")
                .map((f) => (
                  <label key={f.key} className="mb-3 flex flex-col gap-1">
                    <span className={label}>{f.label}</span>
                    {f.type === "choice" ? (
                      <select
                        value={values[f.key] ?? ""}
                        onChange={(e) => setValues((m) => ({ ...m, [f.key]: e.target.value }))}
                        className={field}
                      >
                        {f.options?.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type={f.type}
                        min={f.min}
                        max={f.max}
                        step={f.step}
                        placeholder={f.placeholder}
                        value={values[f.key] ?? ""}
                        onChange={(e) => setValues((m) => ({ ...m, [f.key]: e.target.value }))}
                        className={field}
                      />
                    )}
                  </label>
                ))}

              {templateId === "truth_posts" && own && (
                <div className="mb-3 flex flex-col gap-1">
                  <span className={label}>Day counted (US Eastern)</span>
                  <div className="flex flex-wrap gap-1">
                    {own.horizonsSecs.map((secs) => (
                      <button
                        key={secs}
                        onClick={() => setHorizonSecs(secs)}
                        className={chip(secs === horizonSecs)}
                      >
                        {dayChip(secs)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {eventTemplate?.horizonsDays && (
                <div className="mb-3 flex flex-col gap-1">
                  <span className={label}>Decided by</span>
                  <div className="flex flex-wrap gap-1">
                    {eventTemplate.horizonsDays.map((d) => (
                      <button
                        key={d}
                        onClick={() => setHorizonDays(d)}
                        className={chip(d === horizonDays)}
                      >
                        {d === 1 ? "Tomorrow" : `In ${d} days`}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {v.ok && v.event && (
                <div className="mb-3">
                  <button
                    onClick={() => setShowRules((s) => !s)}
                    className="text-[12px] text-primary hover:underline"
                  >
                    {showRules ? "Hide the rules" : "Read the rules"}
                  </button>
                  {showRules && (
                    <p className="mt-1 whitespace-pre-line text-[12px] leading-relaxed text-content-muted">
                      {v.event.rulesText}
                    </p>
                  )}
                </div>
              )}

              <p className="mb-4 text-[12px] text-content-faint">
                The market opens as a pool with the platform&apos;s small start share. Our agent
                proposes the result with evidence; position holders can dispute it for 2 hours
                before it pays out. You earn the creator share of its trading fees.
              </p>

              <Button
                variant="primary"
                onClick={() => onSubmit(body)}
                disabled={!v.ok}
                className="w-full justify-center"
              >
                Create market
              </Button>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
