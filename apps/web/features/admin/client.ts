// A tiny fetch wrapper for the admin write endpoints: every one of them takes
// a JSON body of at least `{ reason, confirm }` and returns `{ error }` on
// failure (spec 0015 AC-1, AC-9). Throws on failure so `ConfirmDialog`'s
// `onConfirm` can just `await` this and let its own catch show the message.
export async function postAdminAction(
  path: string,
  reason: string,
  extra?: Record<string, unknown>,
  method: "POST" | "PATCH" = "POST",
): Promise<unknown> {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason, confirm: true, ...extra }),
  });
  const payload = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) throw new Error(payload?.error ?? `request failed (${res.status})`);
  return payload;
}
