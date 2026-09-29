// Every API route is classified (spec 0020 AC-14): each exported handler (except
// OPTIONS) is `protect(<class>, ...)`. A new route cannot ship unprotected.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const API = fileURLToPath(new URL("../../app/api", import.meta.url));

function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return routes(p);
    return name === "route.ts" ? [p] : [];
  });
}

const METHOD =
  /export\s+(?:(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b|const\s+(GET|POST|PUT|PATCH|DELETE)\s*=\s*(protect\(\s*"[a-z_]+")?)/g;

/** The methods the edge's CRS lets through (`ALLOWED_METHODS` in its Dockerfile). */
function edgeAllowedMethods(): Set<string> {
  const dockerfile = readFileSync(
    fileURLToPath(new URL("../../../../infra/edge/Dockerfile", import.meta.url)),
    "utf8",
  );
  const m = /ALLOWED_METHODS="([A-Z ]+)"/.exec(dockerfile);
  if (!m?.[1]) throw new Error("ALLOWED_METHODS not found in infra/edge/Dockerfile");
  return new Set(m[1].split(" "));
}

describe("route protection coverage (spec 0020 AC-14)", () => {
  it("wraps every exported handler in protect()", () => {
    const missing: string[] = [];
    for (const file of routes(API)) {
      const route = relative(API, file).replace(/\/route\.ts$/, "");
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(METHOD)) {
        const method = m[1] ?? m[2];
        const wrapped = m[2] !== undefined && m[3] !== undefined;
        if (!wrapped) missing.push(`${route} ${method}`);
      }
    }
    expect(missing).toEqual([]);
  });

  // The edge is the only way in: a method a route serves but the CRS does not allow is
  // refused with 403 before the app sees it (the OSINT channel PATCH once was).
  it("lets every method an API route serves through the edge", () => {
    const allowed = edgeAllowedMethods();
    const refused: string[] = [];
    for (const file of routes(API)) {
      const route = relative(API, file).replace(/\/route\.ts$/, "");
      const src = readFileSync(file, "utf8");
      const methods = [...src.matchAll(METHOD)].map((m) => m[1] ?? m[2]);
      if (/export\s+(?:async\s+function|const|function)\s+OPTIONS\b/.test(src))
        methods.push("OPTIONS");
      for (const method of methods)
        if (method && !allowed.has(method)) refused.push(`${route} ${method}`);
    }
    expect(refused).toEqual([]);
  });
});
