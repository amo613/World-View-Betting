// Client-side conflation (spec 0012 AC-3, AC-7), the mirror image of the
// engine's own conflate()/BoundedQueue (apps/engine/src/realtime/mod.rs): a
// snapshot always resets the buffer; a delta at or below the current version is
// discarded (never applied to an unknown or older base); a state channel keeps
// only the latest value, an event channel keeps every value in arrival order.
// Pure reducer, no timers or sockets, so every rule here is unit tested directly.
export interface ChannelState<T> {
  /** -1 before any snapshot; otherwise the highest version applied. */
  version: number;
  hasSnapshot: boolean;
  /** The latest value (every channel has one once snapshotted). */
  latest: T | null;
  /** Every value kept in arrival order; for a state channel this is just [latest]. */
  events: T[];
  /** Set when an event may have been missed (a reconnect, or a server gap
   * signal); cleared by the next snapshot (AC-7's resync-on-gap). */
  gap: boolean;
}

export function initialChannelState<T>(): ChannelState<T> {
  return { version: -1, hasSnapshot: false, latest: null, events: [], gap: false };
}

export type ChannelFrame<T> =
  | { type: "snapshot"; version: number; data: T }
  | { type: "delta"; version: number; data: T }
  | { type: "gap" };

/** Apply one frame to a channel's state. `isState` selects the conflation rule:
 * true keeps only the latest value, false appends to the kept event log. */
export function applyFrame<T>(
  state: ChannelState<T>,
  frame: ChannelFrame<T>,
  isState: boolean,
): ChannelState<T> {
  if (frame.type === "gap") {
    return state.gap ? state : { ...state, gap: true };
  }
  if (frame.type === "snapshot") {
    return {
      version: frame.version,
      hasSnapshot: true,
      latest: frame.data,
      events: [frame.data],
      gap: false,
    };
  }
  // delta: never before a snapshot, never at-or-below the version already applied (AC-3).
  if (!state.hasSnapshot || frame.version <= state.version) return state;
  return {
    version: frame.version,
    hasSnapshot: true,
    latest: frame.data,
    events: isState ? [frame.data] : [...state.events, frame.data],
    gap: state.gap,
  };
}

/** Fold a whole batch of frames (e.g. everything queued during one tick) in
 * order — a convenience over calling applyFrame in a loop. */
export function applyFrames<T>(
  state: ChannelState<T>,
  frames: ChannelFrame<T>[],
  isState: boolean,
): ChannelState<T> {
  return frames.reduce((acc, frame) => applyFrame(acc, frame, isState), state);
}
