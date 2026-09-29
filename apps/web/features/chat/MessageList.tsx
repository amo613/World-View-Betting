"use client";
import { Flag } from "@phosphor-icons/react";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
import { redactMessage } from "./tombstone";
import { isOwnMessage, type ChatMessageView } from "./types";

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** The message thread for one room (spec 0013 AC-3, AC-4, AC-11): `messages`
 * oldest first, so the newest sits at the bottom; a hidden message renders as a
 * tombstone, and every visible message (except your own) carries a report action. */
export function MessageList({
  messages,
  currentUserId,
  onReport,
}: {
  messages: ChatMessageView[];
  /** The signed in viewer's Privy id (null when signed out). */
  currentUserId: string | null;
  onReport: (messageId: string) => void;
}) {
  if (messages.length === 0) {
    return (
      <p className="py-6 text-center text-[12px] text-content-faint">
        No messages yet — say something.
      </p>
    );
  }

  return (
    <ul className="flex flex-col gap-2 overflow-y-auto">
      {messages.map((raw) => {
        const message = redactMessage(raw);
        const isMine = isOwnMessage(message, currentUserId);
        return (
          <li
            key={message.id}
            className={cn(
              "group flex flex-col gap-0.5 rounded-control px-2 py-1",
              "hover:bg-surface-raised",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[12px]">
                <span
                  className={cn(
                    "font-medium",
                    message.isDeleted ? "text-content-faint" : "text-content",
                  )}
                >
                  {message.author.displayName}
                </span>
                <span className="text-content-faint">{timeOf(message.createdAt)}</span>
              </span>
              {!isMine && !message.isDeleted && (
                <Tooltip label="Report message">
                  <button
                    onClick={() => onReport(message.id)}
                    aria-label="Report message"
                    className="rounded-control p-0.5 text-content-faint opacity-0 transition-opacity hover:text-no group-hover:opacity-100"
                  >
                    <Flag size={12} />
                  </button>
                </Tooltip>
              )}
            </div>
            <p
              className={cn(
                "text-[13px]",
                message.isDeleted ? "italic text-content-faint" : "text-content",
              )}
            >
              {message.body}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
