// The map's own refresh clock: live layers change while the viewer does not move the
// map (planes, ships, quakes, news), so their data reloads on a timer too, not only on
// a pan or zoom. A hidden tab pauses the timer and catches up once it shows again.

/** How often the active live layers reload while the tab is visible. The engine
 * rebuilds each layer snapshot every 15 s at most (realtime/mapcache.rs) and the
 * fastest feeds land every 30 to 60 s; at 30 s one tab adds 2 requests per layer per
 * minute, under 2 % of the map budget of 120 per layer (two tabs, spec 0020). */
export const LAYER_REFRESH_MS = 30_000;

/** The instability index is rebuilt every 15 minutes (engine layers/instability.rs). */
export const INSTABILITY_REFRESH_MS = 15 * 60_000;

type VisibilityDoc = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;

/** Calls `tick` every `ms` while `doc` is visible, and once at once when it becomes
 * visible again after being hidden. Returns the function that stops it. */
export function refreshTicks(tick: () => void, ms: number, doc: VisibilityDoc): () => void {
  const timer = setInterval(() => {
    if (doc.visibilityState === "visible") tick();
  }, ms);
  let wasHidden = doc.visibilityState !== "visible";
  const onVisibility = () => {
    const visible = doc.visibilityState === "visible";
    if (visible && wasHidden) tick();
    wasHidden = !visible;
  };
  doc.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearInterval(timer);
    doc.removeEventListener("visibilitychange", onVisibility);
  };
}
