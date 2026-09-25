// The WebSocket message protocol (spec 0012's API surface table). A hand-typed
// stand-in for the engine's ts-rs generated bindings (spec 0012 AC-2: "every
// message has a typed schema generated for the web client"), which do not exist
// yet in this repo; swap these for the generated types at integration time
// without touching call sites (channel/version/state stay the same shape).
export interface SubscribeMessage {
  type: "subscribe";
  channel: string;
}

export interface UnsubscribeMessage {
  type: "unsubscribe";
  channel: string;
}

export interface PingMessage {
  type: "ping";
}

export type ClientMessage = SubscribeMessage | UnsubscribeMessage | PingMessage;

export interface SnapshotMessage {
  type: "snapshot";
  channel: string;
  version: number;
  state: unknown;
}

export interface DeltaMessage {
  type: "delta";
  channel: string;
  version: number;
  patch: unknown;
}

export interface ViewerCountMessage {
  type: "viewer_count";
  market: string;
  n: number;
}

/** Not in the spec's message table verbatim, but implied by AC-7/AC-15: the
 * server (or this client's own reconnect) signals that an event channel may
 * have missed a message and must resync from a fresh snapshot. */
export interface GapMessage {
  type: "gap";
  channel: string;
}

export interface PongMessage {
  type: "pong";
}

export type ServerMessage =
  SnapshotMessage | DeltaMessage | ViewerCountMessage | GapMessage | PongMessage;
