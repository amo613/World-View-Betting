// The one plain notice a user action shows on 429 (spec 0020 AC-18), in the chosen language.
import { tNow } from "@/features/i18n/useT";
import { retryAfterSecs } from "./backoff";

/** "Too many requests, try again in N seconds." for a 429, else null. */
export function limitNotice(res: Response): string | null {
  const n = retryAfterSecs(res);
  return n === null ? null : tNow("protection.rateLimited", { n });
}
