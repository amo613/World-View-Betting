// The engine's HTTP base url for server side reads (private network on Railway).
export const engineUrl = (): string =>
  (process.env.ENGINE_HTTP_URL ?? "http://localhost:8080").replace(/\/$/, "");
