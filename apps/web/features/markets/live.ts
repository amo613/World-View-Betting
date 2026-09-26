"use client";
// Live feel for markets (spec 0019 AC-5): the time left turns amber under an hour
// and red under ten minutes, and a chance that changes flashes briefly.
import { useEffect, useRef, useState } from "react";

const HOUR = 3_600;
const TEN_MINUTES = 600;

/** The text color of a time left: calm, then amber, then red. */
export function urgencyClass(until: number, now: number): string {
  const left = until - now;
  if (left <= 0) return "text-content-muted";
  if (left < TEN_MINUTES) return "text-no";
  if (left < HOUR) return "text-signal";
  return "text-content-muted";
}

/** "up" or "down" for a moment after `value` changes, else null. */
export function useFlash(value: number | undefined, ms = 900): "up" | "down" | null {
  const prev = useRef(value);
  const [flash, setFlash] = useState<"up" | "down" | null>(null);
  useEffect(() => {
    const before = prev.current;
    prev.current = value;
    if (before === undefined || value === undefined || before === value) return;
    setFlash(value > before ? "up" : "down");
    const id = setTimeout(() => setFlash(null), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return flash;
}

export const flashClass = (f: "up" | "down" | null): string =>
  f === "up" ? "gev-flash-up" : f === "down" ? "gev-flash-down" : "";
