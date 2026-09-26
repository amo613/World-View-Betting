"use client";
// The public profile switch (spec 0019 AC-15): opt in to a creator page at
// /creator/{wallet} and a name on the leaderboard; off by default.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { authedFetch } from "./useAuth";

export function ProfileSetting({ address }: { address: string }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [handle, setHandle] = useState("");
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    authedFetch("/api/me/profile")
      .then((r) => r.json() as Promise<{ publicProfile?: boolean; handle?: string | null }>)
      .then((p) => {
        setOn(p.publicProfile ?? false);
        setHandle(p.handle ?? "");
      })
      .catch(() => setOn(false));
  }, []);

  const save = async (next: boolean) => {
    setNote(null);
    const res = await authedFetch("/api/me/profile", { publicProfile: next, handle });
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.ok) {
      setOn(next);
      setNote(next ? "Your profile is public." : "Your profile is private.");
    } else setNote(j.error ?? `Not saved (${res.status})`);
  };

  if (on === null) return null;
  return (
    <div className="flex flex-col gap-2 rounded-panel border border-hairline bg-surface p-3">
      <div className="flex items-center justify-between">
        <span className="font-data text-[11px] uppercase tracking-[0.08em] text-content-faint">
          Public profile
        </span>
        {on && (
          <a
            href={`/creator/${address}`}
            className="font-data text-[11px] text-primary hover:underline"
          >
            view
          </a>
        )}
      </div>
      <p className="text-[12px] text-content-muted">
        Show your markets, their volume, the fees you earned and your dispute rate on a public page,
        and your name on the leaderboard.
      </p>
      <label className="flex flex-col gap-1">
        <span className="text-[12px] text-content-muted">Name (3 to 20 letters, digits or _)</span>
        <input
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          placeholder="your_name"
          className="rounded-control border border-hairline bg-ground px-2 py-1.5 text-[12px] text-content outline-none focus:border-primary"
        />
      </label>
      <Button onClick={() => void save(!on)} className="justify-center">
        {on ? "Make my profile private" : "Make my profile public"}
      </Button>
      {note && <p className="font-data text-[12px] text-content-muted">{note}</p>}
    </div>
  );
}
