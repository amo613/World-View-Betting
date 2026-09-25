"use client";
// Client-direct camera image (spec 0006 AC-11): the imagery loads straight from
// the source, never re-hosted here. Snapshot feeds auto-refresh with a cache
// busting query so the view stays as live as the source allows; a transient load
// error keeps retrying and only falls back to a source link after several
// consecutive failures. Cameras are a display layer only, never a resolution input.
import { useEffect, useRef, useState } from "react";
import type { Camera } from "./cameras";

const REFRESH_MS = 3_000;
const MAX_ERRORS = 4;

export function CameraView({ camera }: { camera: Camera }) {
  const [tick, setTick] = useState(() => Date.now());
  const [errors, setErrors] = useState(0);
  const errorsRef = useRef(0);
  const refreshing = camera.kind === "snapshot" || camera.kind === "mjpeg";

  useEffect(() => {
    setErrors(0);
    errorsRef.current = 0;
    setTick(Date.now());
    if (!refreshing) return;
    const t = setInterval(() => setTick(Date.now()), REFRESH_MS);
    return () => clearInterval(t);
  }, [camera.url, refreshing]);

  const dead = errors >= MAX_ERRORS;
  const sep = camera.url.includes("?") ? "&" : "?";
  const liveSrc = `${camera.url}${sep}_t=${tick}`;

  return (
    <div className="flex flex-col gap-2">
      {refreshing && !dead ? (
        // eslint-disable-next-line @next/next/no-img-element -- client-direct, never re-hosted
        <img
          key={camera.id}
          src={liveSrc}
          alt={`${camera.name} live camera`}
          className="aspect-video w-full rounded-control border border-hairline bg-ground object-cover"
          onLoad={() => {
            errorsRef.current = 0;
            if (errors !== 0) setErrors(0);
          }}
          onError={() => {
            errorsRef.current += 1;
            setErrors(errorsRef.current);
            if (errorsRef.current < MAX_ERRORS) setTimeout(() => setTick(Date.now()), 800);
          }}
        />
      ) : (
        <a
          href={camera.url}
          target="_blank"
          rel="noreferrer"
          className="grid aspect-video place-items-center rounded-control border border-hairline bg-surface text-[13px] text-content hover:bg-surface-raised"
        >
          {dead ? "Feed unavailable — open at source ↗" : "Open live camera ↗"}
        </a>
      )}
      {refreshing && !dead && (
        <span className="flex items-center gap-1.5 text-[11px] text-signal">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-signal" /> LIVE · display only,
          never a resolution input
        </span>
      )}
    </div>
  );
}
