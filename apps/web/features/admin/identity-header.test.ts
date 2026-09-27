// A client supplied identity header never stands in for a Privy session: a request
// carrying only `x-gev-user-id` (the removed test fallback) is anonymous for the
// admin gate and for chat, and never reaches the database.
import { describe, expect, it } from "vitest";
import type { Database } from "@gev/db";
import { NextRequest } from "next/server";

// lib/privy.ts validates its config on import; the modules load after this is set.
process.env.NEXT_PUBLIC_PRIVY_APP_ID ??= "test-app-id";

const untouchable = new Proxy({} as Database, {
  get() {
    throw new Error("the database must not be read");
  },
});

const forged = () =>
  new NextRequest("http://localhost/api/admin/treasury", {
    headers: { "x-gev-user-id": "did:privy:the-admin" },
  });

describe("identity header", () => {
  it("does not sign anyone in", async () => {
    const { getSessionUser: adminUser } = await import("./auth");
    const { getSessionUser: chatUser } = await import("@/features/chat/auth");
    expect(await adminUser(untouchable, forged())).toBeNull();
    expect(await chatUser(untouchable, forged())).toBeNull();
  });
});
