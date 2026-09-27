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
});
