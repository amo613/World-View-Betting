"use client";
// Follow a trader with a public profile (spec 0019 AC-24): their trades reach the
// follower's inbox. Uses the session cookie of a sign in on the map.
import { useEffect, useState } from "react";
import { backgroundFetch } from "@/features/protection/backoff";

export function FollowButton({ wallet }: { wallet: string }) {
  const [following, setFollowing] = useState<boolean | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    backgroundFetch("/api/follows", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { items: { wallet: string }[] } | null) =>
        setFollowing(d ? d.items.some((i) => i.wallet === wallet) : null),
      )
      .catch(() => setFollowing(null));
  }, [wallet]);

  const toggle = async () => {
    setNote(null);
    const res = await fetch("/api/follows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet, on: !following }),
    });
    const j = (await res.json().catch(() => ({}))) as { error?: string; following?: boolean };
    if (res.status === 401) return setNote("Sign in on the map to follow traders.");
    if (!res.ok) return setNote(j.error ?? `Not saved (${res.status})`);
    setFollowing(!!j.following);
  };

  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        onClick={() => void toggle()}
        className="rounded-control border border-primary px-4 py-1.5 text-[13px] font-semibold text-primary hover:bg-primary hover:text-primary-fg"
      >
        {following ? "Following" : "Follow"}
      </button>
      {note && <span className="text-[12px] text-content-muted">{note}</span>}
    </div>
  );
}
