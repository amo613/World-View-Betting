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

/** Many channels in one message (spec 0020 AC-20): counts once toward the rate. */
export interface BatchSubscribeMessage {
  subscribe: string[];
}

/** Signs the socket in with a ticket from `/api/realtime/ticket` (spec 0020 AC-21). */
export interface AuthMessage {
  type: "auth";
  ticket: string;
}

export type ClientMessage =
  SubscribeMessage | UnsubscribeMessage | PingMessage | BatchSubscribeMessage | AuthMessage;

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

export interface AuthOkMessage {
  type: "auth_ok";
  exp: number;
}

/** The ticket expired: owner channels pause until a fresh `auth`. */
export interface AuthExpiredMessage {
  type: "auth_expired";
}

export interface ErrorMessage {
  type: "error";
  code: number;
  channel: string;
  message: string;
}

export type ServerMessage =
  | SnapshotMessage
  | DeltaMessage
  | ViewerCountMessage
  | GapMessage
  | PongMessage
  | AuthOkMessage
  | AuthExpiredMessage
  | ErrorMessage;
