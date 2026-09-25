"use client";
import { PaperPlaneRight } from "@phosphor-icons/react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";

const MAX_LEN = 500;

/** The message input (spec 0013 AC-3, AC-9). Signed out shows "Sign in to
 * chat" (mirrors `Faucet`/`MarketPanel`'s connected/onConnect convention);
 * every actual accept/reject decision is the server's — this only disables
 * an obviously empty or over-limit send client side. */
export function Composer({
  connected,
  onConnect,
  onSend,
  sending = false,
  error,
}: {
  connected: boolean;
  onConnect: () => void;
  onSend: (body: string) => void;
  sending?: boolean;
  error?: string | null;
}) {
  const [text, setText] = useState("");

  const submit = () => {
    const body = text.trim();
    if (!connected) return onConnect();
    if (body.length === 0 || sending) return;
    onSend(body);
    setText("");
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value.slice(0, MAX_LEN))}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          disabled={!connected}
          placeholder={connected ? "Message the room…" : "Sign in to chat"}
          aria-label="Chat message"
          className="min-w-0 flex-1 rounded-control border border-hairline bg-ground px-3 py-2 text-[13px] text-content outline-none focus:border-primary disabled:opacity-50"
        />
        <Button
          variant="primary"
          onClick={submit}
          disabled={sending || (connected && text.trim().length === 0)}
        >
          {connected ? <PaperPlaneRight size={14} weight="fill" /> : "Sign in"}
        </Button>
      </div>
      {error && <p className="text-[11px] text-no">{error}</p>}
    </div>
  );
}
