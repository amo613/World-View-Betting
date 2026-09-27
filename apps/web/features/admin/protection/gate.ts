// The admin Protection routes' shared gate (spec 0020 AC-12): the admin wallet only.
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { requireAdmin } from "@/features/admin/auth";
import { ProtectionAdminError } from "./admin";

export async function asAdmin(
  req: NextRequest,
  run: (adminId: string) => Promise<unknown>,
): Promise<NextResponse> {
  const gate = await requireAdmin(getDb(), req).catch(() => ({
    ok: false as const,
    status: 401 as const,
  }));
  if (!gate.ok)
    return NextResponse.json(
      { error: gate.status === 401 ? "sign in required" : "admin only" },
      { status: gate.status },
    );
  try {
    return NextResponse.json(await run(gate.user.id));
  } catch (err) {
    if (err instanceof ProtectionAdminError)
      return NextResponse.json(
        { error: err.message },
        { status: err.message.includes("Redis") ? 503 : 400 },
      );
    console.error("admin/protection:", err);
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
}
