"use client";
import { Pause, Play, Radio, SpeakerHigh, SpeakerX, Stop } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import type { PlayerState, Station } from "./types";

const RADIO_PLAY_TIMEOUT_MS = 8_000; // RADIO_PLAY_TIMEOUT_SECS (AC-7)

/** The docked mini player (spec 0014 AC-2, AC-4, AC-7): play, pause, stop,
 * volume, station name/country/favicon, no now-playing metadata, no
 * favorites. Exactly one stream plays at a time — playing a new `station`
 * prop replaces the previous one; a stream that does not start within
 * `RADIO_PLAY_TIMEOUT_SECS` fails with a visible "station unavailable",
 * never a silent hang. Audio is always client direct (AC-6): this element
 * points straight at the station's resolved url, never a proxy. */
export function MiniPlayer({ station, onStop }: { station: Station | null; onStop?: () => void }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [state, setState] = useState<PlayerState>("idle");
  const [volume, setVolume] = useState(0.7);
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    const audio = audioRef.current;
    if (!station || !audio) {
      setState("idle");
      return;
    }
    setState("loading");
    audio.src = station.url;
    audio.volume = muted ? 0 : volume;

    const timeout = setTimeout(
      () => setState((s) => (s === "loading" ? "error" : s)),
      RADIO_PLAY_TIMEOUT_MS,
    );
    const onPlaying = () => {
      clearTimeout(timeout);
      setState("playing");
    };
    const onError = () => {
      clearTimeout(timeout);
      setState("error");
    };
    audio.addEventListener("playing", onPlaying);
    audio.addEventListener("error", onError);
    audio.play().catch(onError);

    return () => {
      clearTimeout(timeout);
      audio.removeEventListener("playing", onPlaying);
      audio.removeEventListener("error", onError);
    };
    // Intentionally keyed on the station identity, not `muted`/`volume` (the
    // separate effect below owns those without restarting the stream).
  }, [station?.uuid, station?.url]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = muted ? 0 : volume;
  }, [volume, muted]);

  const togglePlayPause = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (state === "playing") {
      audio.pause();
      setState("paused");
    } else if (state === "paused") {
      setState("loading");
      audio.play().catch(() => setState("error"));
    }
  };

  const stop = () => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
    }
    setState("idle");
    onStop?.();
  };

  return (
    <div className="flex items-center gap-2 rounded-control border border-hairline bg-surface px-2 py-1.5">
      <audio ref={audioRef} />
      <div className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-control bg-surface-raised">
        {station?.favicon ? (
          // eslint-disable-next-line @next/next/no-img-element -- third-party favicon, not an optimizable local asset
          <img src={station.favicon} alt="" className="h-full w-full object-cover" />
        ) : (
          <Radio size={14} className="text-content-faint" />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] text-content">
          {station?.name ?? "No station playing"}
        </div>
        <div className="truncate text-[11px] text-content-faint">
          {state === "error"
            ? "Station unavailable, pick another."
            : station
              ? `${station.country} · ${state}`
              : "Pick a station on the map or near you"}
        </div>
      </div>

      <button
        onClick={togglePlayPause}
        disabled={!station || state === "error" || state === "loading"}
        aria-label={state === "playing" ? "Pause" : "Play"}
        className={cn(
          "rounded-control p-1.5 text-content hover:bg-surface-raised disabled:opacity-40",
        )}
      >
        {state === "playing" ? <Pause size={14} weight="fill" /> : <Play size={14} weight="fill" />}
      </button>
      <button
        onClick={stop}
        disabled={!station}
        aria-label="Stop"
        className="rounded-control p-1.5 text-content hover:bg-surface-raised disabled:opacity-40"
      >
        <Stop size={14} weight="fill" />
      </button>
      <button
        onClick={() => setMuted((m) => !m)}
        aria-label={muted ? "Unmute" : "Mute"}
        className="rounded-control p-1.5 text-content-muted hover:bg-surface-raised"
      >
        {muted || volume === 0 ? <SpeakerX size={14} /> : <SpeakerHigh size={14} />}
      </button>
      <input
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={volume}
        onChange={(e) => setVolume(Number(e.target.value))}
        aria-label="Volume"
        className="w-16 accent-signal"
      />
    </div>
  );
}
