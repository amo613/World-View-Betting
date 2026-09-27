// The observe or enforce switch per app layer (spec 0020 contract 4, AC-17): the
// Redis hash `protection:mode`, read at most every 5 s; missing means observe.
import { MODE_FIELDS, modeOf, type ModeField, type ProtectionMode } from "@gev/domain/protection";
import { withBudget } from "./store";

const TTL_MS = 5_000;
let cached: { at: number; modes: Record<ModeField, ProtectionMode> } | null = null;

export async function modes(nowMs = Date.now()): Promise<Record<ModeField, ProtectionMode>> {
  if (cached && nowMs - cached.at < TTL_MS) return cached.modes;
  const raw = await withBudget((r) => r.hgetall("protection:mode"));
  const next = Object.fromEntries(MODE_FIELDS.map((f) => [f, modeOf(raw?.[f])])) as Record<
    ModeField,
    ProtectionMode
  >;
  // A failed read keeps the last known modes rather than flipping to observe.
  if (raw || !cached) cached = { at: nowMs, modes: next };
  return cached.modes;
}

export const mode = async (field: ModeField): Promise<ProtectionMode> => (await modes())[field];

/** For tests. */
export const resetModes = (): void => {
  cached = null;
};
