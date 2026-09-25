// Jittered exponential backoff for WebSocket reconnects (spec 0012 AC-15): full
// jitter (AWS's algorithm) so many clients reconnecting after one engine
// redeploy spread out instead of stampeding it in lockstep. Pure and
// deterministic given an injected random source, so it is unit tested directly.
export function backoffDelayMs(
  attempt: number,
  baseMs: number,
  maxMs: number,
  random: () => number = Math.random,
): number {
  const cap = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.floor(random() * cap);
}
