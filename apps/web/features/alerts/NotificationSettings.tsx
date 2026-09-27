"use client";
// Where alerts go and what the user watches (spec 0019 AC-23 to AC-25): the inbox
// always; web push on this browser; Telegram when the bot is set up; the watch
// areas and the followed traders, each removable.
import { useCallback, useEffect, useState } from "react";
import { authedFetch } from "@/features/account/useAuth";
import { backgroundFetch } from "@/features/protection/backoff";

interface Area {
  id: string;
  name: string;
  layers: string[];
  markets: boolean;
}
interface Followed {
  wallet: string;
  handle: string | null;
}

export function NotificationSettings() {
  const [push, setPush] = useState<"off" | "on" | "unavailable" | "blocked">("off");
  const [tg, setTg] = useState<{ available: boolean; linked: boolean } | null>(null);
  const [tgLink, setTgLink] = useState<string | null>(null);
  const [areas, setAreas] = useState<Area[]>([]);
  const [follows, setFollows] = useState<Followed[]>([]);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [a, f, t] = await Promise.all([
      authedFetch("/api/areas").then((r) => (r.ok ? r.json() : { items: [] })),
      authedFetch("/api/follows").then((r) => (r.ok ? r.json() : { items: [] })),
      authedFetch("/api/me/telegram").then((r) => (r.ok ? r.json() : null)),
    ]);
    setAreas((a as { items: Area[] }).items);
    setFollows((f as { items: Followed[] }).items);
    setTg(t as { available: boolean; linked: boolean } | null);
  }, []);

  useEffect(() => {
    void load();
    if (!("serviceWorker" in navigator) || !("PushManager" in window))
      return setPush("unavailable");
    if (Notification.permission === "denied") return setPush("blocked");
    navigator.serviceWorker
      .getRegistration("/sw.js")
      .then((r) => r?.pushManager.getSubscription())
      .then((s) => setPush(s ? "on" : "off"))
      .catch(() => {});
  }, [load]);

  const enablePush = async () => {
    setNote(null);
    const { publicKey } = (await (await backgroundFetch("/api/push")).json()) as {
      publicKey: string | null;
    };
    if (!publicKey) return setNote("Push alerts are not set up on this server.");
    if ((await Notification.requestPermission()) !== "granted") return setPush("blocked");
    const reg = await navigator.serviceWorker.register("/sw.js");
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      // The push manager takes the base64url key as it is.
      applicationServerKey: publicKey,
    });
    const res = await authedFetch("/api/push", sub.toJSON());
    if (!res.ok) return setNote(`Push not saved (${res.status})`);
    setPush("on");
  };

  const disablePush = async () => {
    const reg = await navigator.serviceWorker.getRegistration("/sw.js");
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await fetch("/api/push", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      });
      await sub.unsubscribe();
    }
    setPush("off");
  };

  const linkTelegram = async () => {
    const res = await authedFetch("/api/me/telegram", {});
    const j = (await res.json().catch(() => ({}))) as { link?: string; error?: string };
    if (j.link) setTgLink(j.link);
    else setNote(j.error ?? "Telegram is not set up.");
  };

  const removeArea = async (id: string) => {
    await fetch(`/api/areas/${id}`, { method: "DELETE" });
    setAreas((xs) => xs.filter((a) => a.id !== id));
  };
  const unfollow = async (wallet: string) => {
    await authedFetch("/api/follows", { wallet, on: false });
    setFollows((xs) => xs.filter((f) => f.wallet !== wallet));
  };

  const row = "flex items-center justify-between gap-2 text-[12px]";
  const link = "font-data text-[11px] text-primary hover:underline";
  return (
    <div className="flex flex-col gap-2 rounded-panel border border-hairline bg-surface p-3">
      <span className="font-data text-[11px] uppercase tracking-[0.08em] text-content-faint">
        Alerts
      </span>
      <div className={row}>
        <span className="text-content-muted">Inbox (the bell at the top)</span>
        <span className="font-data text-[11px] text-content">always on</span>
      </div>
      <div className={row}>
        <span className="text-content-muted">Push on this browser</span>
        {push === "on" ? (
          <button type="button" onClick={() => void disablePush()} className={link}>
            turn off
          </button>
        ) : push === "off" ? (
          <button type="button" onClick={() => void enablePush()} className={link}>
            turn on
          </button>
        ) : (
          <span className="font-data text-[11px] text-content-faint">
            {push === "blocked" ? "blocked in the browser" : "not supported"}
          </span>
        )}
      </div>
      <div className={row}>
        <span className="text-content-muted">Telegram</span>
        {!tg?.available ? (
          <span className="font-data text-[11px] text-content-faint">not set up</span>
        ) : tg.linked ? (
          <span className="font-data text-[11px] text-content">linked</span>
        ) : tgLink ? (
          <a href={tgLink} target="_blank" rel="noreferrer" className={link}>
            open the bot to link
          </a>
        ) : (
          <button type="button" onClick={() => void linkTelegram()} className={link}>
            link
          </button>
        )}
      </div>
      {note && <p className="text-[12px] text-content-muted">{note}</p>}
      <span className="mt-1 font-data text-[11px] uppercase tracking-[0.08em] text-content-faint">
        Watch areas
      </span>
      {areas.length === 0 ? (
        <p className="text-[12px] text-content-faint">
          None yet: use "Watch this view" on the map, or "Watch around here" on a point.
        </p>
      ) : (
        areas.map((a) => (
          <div key={a.id} className={row}>
            <span className="min-w-0 truncate text-content">
              {a.name}
              <span className="text-content-faint">
                {" "}
                · {a.layers.length} layers{a.markets ? " · markets" : ""}
              </span>
            </span>
            <button type="button" onClick={() => void removeArea(a.id)} className={link}>
              remove
            </button>
          </div>
        ))
      )}
      <span className="mt-1 font-data text-[11px] uppercase tracking-[0.08em] text-content-faint">
        Following
      </span>
      {follows.length === 0 ? (
        <p className="text-[12px] text-content-faint">
          Follow traders with a public profile from the leaderboard.
        </p>
      ) : (
        follows.map((f) => (
          <div key={f.wallet} className={row}>
            <a
              href={`/creator/${f.wallet}`}
              className="min-w-0 truncate text-content hover:underline"
            >
              {f.handle ?? `${f.wallet.slice(0, 4)}…${f.wallet.slice(-4)}`}
            </a>
            <button type="button" onClick={() => void unfollow(f.wallet)} className={link}>
              unfollow
            </button>
          </div>
        ))
      )}
    </div>
  );
}
