// Runs once when the server starts. The check lives behind the runtime test in
// this exact form so the edge bundle drops it (it needs Node's Postgres driver).
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { checkEnvironment } = await import("./lib/env-check");
    checkEnvironment();
  }
}
