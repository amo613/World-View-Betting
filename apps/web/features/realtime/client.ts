// A typed, reconnecting WebSocket client for spec 0012's fan-out gateway:
// snapshot then delta per channel (AC-3), conflation by channel kind
// (channels.ts + conflate.ts), and jittered exponential backoff on disconnect
// (AC-15). The socket constructor is injectable so this runs against a real
// browser WebSocket in the app and a fake one in tests — no network in CI.
import { backoffDelayMs } from "./backoff";
import { channelKey, isStateChannel, type ChannelKey } from "./channels";
import { applyFrame, initialChannelState, type ChannelFrame, type ChannelState } from "./conflate";
import type { ClientMessage, ServerMessage } from "./types";

export type Listener<T> = (state: ChannelState<T>) => void;
export type StatusListener = (open: boolean) => void;

/** The slice of the browser WebSocket interface this client needs, so tests can
 * supply a minimal fake instead of a real socket. */
export interface WebSocketLike {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
}

export interface RealtimeClientOptions {
  url: string;
  /** Defaults to the browser's global WebSocket; inject a fake for tests. */
  createSocket?: (url: string) => WebSocketLike;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /** Injectable for deterministic backoff in tests. */
  random?: () => number;
}

interface ChannelEntry {
  isState: boolean;
  state: ChannelState<unknown>;
  listeners: Set<Listener<unknown>>;
}

const defaultCreateSocket = (url: string): WebSocketLike =>
  new WebSocket(url) as unknown as WebSocketLike;

export class RealtimeClient {
  private readonly url: string;
  private readonly createSocket: (url: string) => WebSocketLike;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly random: () => number;
  private socket: WebSocketLike | null = null;
  private isOpen = false;
  private attempt = 0;
  private closedByUser = true;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly channels = new Map<string, ChannelEntry>();
  private readonly statusListeners = new Set<StatusListener>();

  /** Whether the socket is open right now (the status bar's live dot). */
  isConnected(): boolean {
    return this.isOpen;
  }

  /** Watch the connection state; called at once with the current state. Returns an unsubscribe. */
  subscribeStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.isOpen);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private setOpen(open: boolean): void {
    if (this.isOpen === open) return;
    this.isOpen = open;
    for (const l of this.statusListeners) l(open);
  }

  constructor(opts: RealtimeClientOptions) {
    this.url = opts.url;
    this.createSocket = opts.createSocket ?? defaultCreateSocket;
    this.baseBackoffMs = opts.baseBackoffMs ?? 500;
    this.maxBackoffMs = opts.maxBackoffMs ?? 15_000;
    this.random = opts.random ?? Math.random;
  }

  /** Opens the socket. Safe to call once; subscribe() also connects lazily. */
  connect(): void {
    if (this.socket || this.reconnectTimer) return;
    this.closedByUser = false;
    this.open();
  }

  /** Closes the socket for good (e.g. on unmount): no further reconnects. */
  close(): void {
    this.closedByUser = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.socket?.close();
    this.socket = null;
    this.setOpen(false);
  }

  /** Subscribe to one channel; returns an unsubscribe function. The channel's
   * first listener sends the wire `subscribe` message, and the last one
   * leaving sends `unsubscribe` — one upstream subscription per channel no
   * matter how many components watch it (mirrors the gateway's own fan-out,
   * AC-1). Connects the socket lazily on first use. */
  subscribe<T>(key: ChannelKey, listener: Listener<T>): () => void {
    this.connect();
    const k = channelKey(key);
    let entry = this.channels.get(k);
    if (!entry) {
      entry = {
        isState: isStateChannel(key),
        state: initialChannelState<unknown>(),
        listeners: new Set(),
      };
      this.channels.set(k, entry);
      this.send({ type: "subscribe", channel: k });
    }
    entry.listeners.add(listener as Listener<unknown>);
    listener(entry.state as ChannelState<T>);
    return () => {
      const e = this.channels.get(k);
      if (!e) return;
      e.listeners.delete(listener as Listener<unknown>);
      if (e.listeners.size === 0) {
        this.channels.delete(k);
        this.send({ type: "unsubscribe", channel: k });
      }
    };
  }

  private open(): void {
    const socket = this.createSocket(this.url);
    this.socket = socket;
    socket.onopen = () => {
      this.setOpen(true);
      this.attempt = 0;
      for (const [key, entry] of this.channels) {
        // Any reconnect risks a missed event for a channel that already had
        // data (spec 0012: "no missed update guarantee"); mark it gapped so a
        // consumer knows to wait for the fresh snapshot below, the same
        // resync AC-7 asks for a slow consumer's disconnect. A channel that
        // never got a snapshot yet is not "gapped", just new.
        if (entry.state.hasSnapshot) {
          entry.state = applyFrame(entry.state, { type: "gap" }, entry.isState);
          this.notify(entry);
        }
        this.send({ type: "subscribe", channel: key });
      }
    };
    socket.onmessage = (ev) => this.handleMessage(ev.data);
    socket.onclose = () => this.scheduleReconnect();
    socket.onerror = () => socket.close();
  }

  private scheduleReconnect(): void {
    this.socket = null;
    this.setOpen(false);
    if (this.closedByUser) return;
    const delay = backoffDelayMs(this.attempt, this.baseBackoffMs, this.maxBackoffMs, this.random);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  /** No-ops while the socket is still connecting: a real WebSocket throws if
   * you send before `onopen`. Fine either way — onopen (re)sends a `subscribe`
   * for every current channel once the connection is actually ready. */
  private send(msg: ClientMessage): void {
    if (this.isOpen) this.socket?.send(JSON.stringify(msg));
  }

  private handleMessage(raw: string): void {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(raw) as ServerMessage;
    } catch {
      return; // an unparsable frame is dropped, not fatal (best-effort delivery)
    }
    switch (msg.type) {
      case "pong":
        return;
      case "viewer_count":
        // No explicit version on this message; Date.now() is monotone enough
        // for "keep only the latest count" on a single client (AC-6).
        this.applyAndNotify(channelKey({ kind: "marketViewers", marketId: msg.market }), {
          type: "delta",
          version: Date.now(),
          data: msg.n,
        });
        return;
      case "gap":
        this.applyAndNotify(msg.channel, { type: "gap" });
        return;
      case "snapshot":
        this.applyAndNotify(msg.channel, {
          type: "snapshot",
          version: msg.version,
          data: msg.state,
        });
        return;
      case "delta":
        this.applyAndNotify(msg.channel, { type: "delta", version: msg.version, data: msg.patch });
    }
  }

  private applyAndNotify(key: string, frame: ChannelFrame<unknown>): void {
    const entry = this.channels.get(key);
    if (!entry) return; // a push for a channel we no longer watch
    entry.state = applyFrame(entry.state, frame, entry.isState);
    this.notify(entry);
  }

  private notify(entry: ChannelEntry): void {
    for (const listener of entry.listeners) listener(entry.state);
  }
}
