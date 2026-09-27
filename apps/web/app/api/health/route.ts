// Liveness for the Railway healthcheck: 200 once the server is up, no database or
// RPC call, so a slow dependency never fails a deploy. The startup env check in
// instrumentation.ts already refuses to start the server without its config.
import { NextResponse } from "next/server";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("health", () => {
  return NextResponse.json({ status: "ok" });
});
