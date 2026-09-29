// Chat and social layer view types (spec 0013). IDs cross the wire as strings
// (Postgres bigint identity columns come back as JS `bigint`, which `JSON`
// cannot serialize) — the same convention `features/trade/types.ts` uses for
// on-chain ids.

export type ChatRoomType = "global" | "market";

export interface ChatRoom {
  id: string;
  type: ChatRoomType;
  marketId: string | null;
  /** Display label: "Global" or the market question. */
  label: string;
}

export interface ChatAuthor {
  userId: string;
  /** `handle` when set, else the wallet address shortened (AC-6). */
  displayName: string;
}

export interface ChatMessageView {
  id: string;
  roomId: string;
  author: ChatAuthor;
  body: string;
  createdAt: string; // ISO timestamp
  isDeleted: boolean;
}

export interface PresenceEntry {
  userId: string;
  displayName: string;
  typing: boolean;
}

/** Where a "for you" candidate came from (spec 0013 candidate generation). */
export type FeedSource =
  "held" | "traded" | "category_match" | "region_match" | "trending" | "global";

export interface ForYouItem {
  id: string;
  marketId: string;
  title: string;
  category: string | null;
  source: FeedSource;
}

export type TickerKind = "new_market" | "resolution" | "large_trade";

export interface TickerItem {
  id: string;
  kind: TickerKind;
  marketId: string;
  title: string;
  at: string; // ISO timestamp
  /** Trade size or volume in display USD, when relevant. */
  amountUsd?: number;
}

export type ReportStatus = "open" | "actioned" | "dismissed";

export interface ChatReportView {
  id: string;
  messageId: string;
  reporterUserId: string;
  reason: string | null;
  status: ReportStatus;
  createdAt: string;
}

/** Shortens a base58 wallet address for display: the first 4 and last 4 chars. */
export function shortenWallet(pubkey: string): string {
  return pubkey.length <= 10 ? pubkey : `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}`;
}

export function displayName(user: { walletPubkey: string; handle: string | null }): string {
  return user.handle && user.handle.trim().length > 0
    ? user.handle
    : shortenWallet(user.walletPubkey);
}

/** Whether the signed in viewer wrote this message (their own carries no report
 * action). Both ids are the Privy user id: `chat_messages.user_id` and `/api/me`. */
export function isOwnMessage(message: ChatMessageView, viewerId: string | null): boolean {
  return viewerId !== null && message.author.userId === viewerId;
}
