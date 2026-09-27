"use client";
// A free form market (spec 0017 AC-4): the user asks a question with an end date, the
// agent writes the rules, the user confirms them, and the AI approval decides (AC-29);
// an approved market opens on its own. Asynchronous: the draft is polled like every
// other create (spec 0009 AC-7).
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { authedFetch } from "@/features/account/useAuth";
import type { DraftRules } from "./types";
import { limitNotice } from "@/features/protection/notice";

type Phase = "ask" | "writing" | "confirm" | "reviewing" | "rejected";
interface DraftPoll {
  status?: string;
  marketId?: string;
  error?: string | null;
  note?: string | null;
  rules?: DraftRules | null;
}

const field =
  "rounded-control border border-hairline bg-ground px-3 py-2 text-content outline-none focus:border-primary";
const label = "text-[12px] uppercase tracking-wider text-content-muted";
const when = (ts: number) =>
  new Date(ts * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
/** A datetime-local value (local time) as unix seconds. */
const toSecs = (local: string) => Math.floor(new Date(local).getTime() / 1000);
const localValue = (secs: number) => {
  const d = new Date(secs * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function FreeFormFlow({
  requireSignIn,
  onPublished,
}: {
  requireSignIn: () => boolean;
  onPublished: (marketId: string) => void;
}) {
  const [question, setQuestion] = useState("");
  const [endsAt, setEndsAt] = useState(() =>
    localValue(Math.floor(Date.now() / 1000) + 7 * 86_400),
  );
  const [phase, setPhase] = useState<Phase>("ask");
  const [draftId, setDraftId] = useState<string | null>(null);
  const [rules, setRules] = useState<DraftRules | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  // Poll the draft until it needs the user or is done (about 5 minutes at most).
  const poll = async (id: string) => {
    for (let i = 0; i < 150 && alive.current; i++) {
      const st = (await (
        await authedFetch(`/api/drafts/${id}`)
      )
        .json()
        .catch(() => ({}))) as DraftPoll;
      if (st.status === "rejected") {
        setMessage(st.error ?? "The review did not approve this market.");
        setPhase("rejected");
        return;
      }
      if (st.status === "rules_ready" && st.rules) {
        setRules(st.rules);
        setPhase("confirm");
        return;
      }
      if (st.status === "published" && st.marketId) {
        onPublished(st.marketId);
        return;
      }
      setMessage(st.note ?? null);
      await new Promise((r) => setTimeout(r, 2_000));
    }
    setMessage(
      "This takes longer than usual; the market appears under Markets once it is approved.",
    );
  };

  const ask = async () => {
    if (!requireSignIn()) return;
    setMessage(null);
    setPhase("writing");
    const res = await authedFetch("/api/markets/free-form", { question, endsAt: toSecs(endsAt) });
    const created = (await res.json().catch(() => ({}))) as { draftId?: string; error?: string };
    if (!res.ok || !created.draftId) {
      setMessage(limitNotice(res) ?? created.error ?? `request failed (${res.status})`);
      setPhase("ask");
      return;
    }
    setDraftId(created.draftId);
    await poll(created.draftId);
  };

  const confirm = async () => {
    if (!draftId) return;
    setPhase("reviewing");
    setMessage(null);
    const res = await authedFetch(`/api/drafts/${draftId}/confirm`, {});
    if (!res.ok) {
      const e = (await res.json().catch(() => ({}))) as { error?: string };
      setMessage(limitNotice(res) ?? e.error ?? `request failed (${res.status})`);
      setPhase("confirm");
      return;
    }
    await poll(draftId);
  };

  const again = () => {
    setPhase("ask");
    setRules(null);
    setDraftId(null);
    setMessage(null);
  };

  if (phase === "confirm" && rules)
    return (
      <div className="flex flex-col gap-3">
        <p className="rounded-control border border-hairline bg-ground p-2 text-content">
          {rules.question}
          <span className="mt-1 block text-[12px] text-content-muted">
            {rules.outcomes.join(" · ")}
          </span>
        </p>
        <p className="whitespace-pre-line text-[12px] leading-relaxed text-content-muted">
          {rules.rulesText}
        </p>
        <p className="text-[12px] text-content-faint">
          Trading stops {when(rules.tradingClosesAt)}; decided by {when(rules.resolveAt)}
          {rules.place ? ` · ${rules.place}` : " · world list"}
        </p>
        {message && <p className="text-[12px] text-danger">{message}</p>}
        <div className="flex gap-2">
          <Button
            variant="primary"
            onClick={() => void confirm()}
            className="flex-1 justify-center"
          >
            Confirm these rules
          </Button>
          <Button onClick={again} className="justify-center">
            Ask again
          </Button>
        </div>
      </div>
    );

  if (phase === "writing" || phase === "reviewing")
    return (
      <div className="flex flex-col gap-2">
        <p className="text-content">
          {phase === "writing"
            ? "The agent writes the rules for your question…"
            : "The AI reviews your market…"}
        </p>
        {message && <p className="text-[12px] text-content-muted">{message}</p>}
      </div>
    );

  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1">
        <span className={label}>Your question</span>
        <textarea
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={300}
          rows={3}
          placeholder="Will the Geneva summit end with a signed ceasefire?"
          className={field}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className={label}>Decided by</span>
        <input
          type="datetime-local"
          value={endsAt}
          onChange={(e) => setEndsAt(e.target.value)}
          className={field}
        />
      </label>
      {phase === "rejected" && message && (
        <p className="text-[12px] text-danger">Not approved: {message}</p>
      )}
      {phase === "ask" && message && <p className="text-[12px] text-danger">{message}</p>}
      <p className="text-[12px] text-content-faint">
        Our agent writes clear rules and outcomes for your question; you confirm them, and an AI
        review approves the market before it opens. Up to 5 questions a day.
      </p>
      <Button
        variant="primary"
        onClick={() => void ask()}
        disabled={question.trim().length < 10}
        className="w-full justify-center"
      >
        Write the rules
      </Button>
    </div>
  );
}
