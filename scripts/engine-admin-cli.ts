// The engine's admin actions for the acceptance scripts (spec 0020 AC-28): through
// the local release build's one shot `engine admin <market> <action> [json]`, the
// same code as the admin route, so the scripts work while the engine's HTTP is
// private. Build it first: cargo build -p engine --release
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

const ENGINE = "./target/release/engine";

export async function engineAdmin(
  marketId: string,
  action: "suspend" | "unsuspend" | "void" | "decide" | "propose",
  body: Record<string, unknown> = {},
): Promise<{ sig: string }> {
  if (!existsSync(ENGINE)) throw new Error(`${ENGINE} is missing: cargo build -p engine --release`);
  const { stdout } = await promisify(execFile)(
    ENGINE,
    ["admin", marketId, action, JSON.stringify(body)],
    { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 },
  ).catch((e: { stdout?: string; stderr?: string; message: string }) => {
    throw new Error(
      `engine admin ${action} ${marketId}: ${lastResult(e.stdout) ?? e.stderr ?? e.message}`,
    );
  });
  const result = lastResult(stdout);
  const answer = result ? (JSON.parse(result) as { sig?: string; error?: string }) : {};
  if (!answer.sig)
    throw new Error(`engine admin ${action} ${marketId}: ${answer.error ?? "no result"}`);
  return { sig: answer.sig };
}

function lastResult(stdout: string | undefined): string | null {
  const line = stdout
    ?.split("\n")
    .reverse()
    .find((l) => l.startsWith("ADMIN_RESULT "));
  return line ? line.slice("ADMIN_RESULT ".length) : null;
}
