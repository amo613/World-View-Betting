// Where the browser opens its socket (spec 0020 AC-4): the configured URL while one
// is set (the old domains, until the cut over), else `/ws` on the page's own host,
// which the NGINX edge sends to the engine.
export function socketUrl(
  configured: string | undefined,
  location: { protocol: string; host: string },
): string {
  if (configured) return configured;
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
}
