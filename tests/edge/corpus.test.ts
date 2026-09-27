// The shield's corpora through the edge (spec 0020 AC-8, AC-9, AC-26): with the CRS
// blocking (`MODSEC_RULE_ENGINE=On`, edge in enforce mode) every attack is refused
// with `blocked` and every real request passes; in observe mode every attack passes
// and is recorded as a security event. Raw paths go out as written (node:http, no URL
// normalization).
import { readFileSync } from "node:fs";
import { request } from "node:http";
import Redis from "ioredis";
import { afterAll, describe, expect, it } from "vitest";

const MODE = process.env.EDGE_MODE ?? "observe";
const CRS_ON = process.env.MODSEC_RULE_ENGINE === "On";
const redis = new Redis("redis://127.0.0.1:6390", { maxRetriesPerRequest: 1 });
afterAll(() => redis.quit());

interface Item {
  name: string;
  method: string;
  path: string;
  body?: unknown;
  ua?: string;
}

const benign = JSON.parse(readFileSync("tests/edge/corpus/benign.json", "utf8")) as Item[];
const attacks: Item[] = readFileSync("tests/edge/corpus/attacks.txt", "utf8")
  .split("\n")
  .filter((l) => l.trim() && !l.trimStart().startsWith("#"))
  .map((line) => {
    const ua = /^UA (.+?) (GET|POST|DELETE) /.exec(line);
    const rest = ua ? line.slice(line.indexOf(` ${ua[2]} `) + 1) : line;
    const [method, path, ...body] = rest.split(" ");
    return {
      name: line,
      method: method!,
      path: path!,
      body: body.length ? (JSON.parse(body.join(" ")) as unknown) : undefined,
      ua: ua?.[1],
    };
  });

function send(item: Item, ip: string): Promise<{ status: number; body: string }> {
  const payload = item.body === undefined ? undefined : JSON.stringify(item.body);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: 8088,
        method: item.method,
        path: item.path,
        headers: {
          "user-agent": item.ua ?? "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_4) edge-suite",
          accept: "application/json",
          "x-test-client": ip,
          ...(payload
            ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        let body = "";
        res.on("data", (c: Buffer) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** The rules the edge reported for an address (the diagnosis of a false positive). */
async function rulesFor(ip: string): Promise<string> {
  const rows = await redis.xrevrange("sec:events", "+", "-", "COUNT", 3000);
  return rows
    .map(([, f]) => Object.fromEntries(f.flatMap((v, i) => (i % 2 ? [] : [[v, f[i + 1]!]]))))
    .filter((e) => e.ip === ip)
    .map((e) => `${e.kind} ${e.rule} ${e.detail ?? ""}`)
    .join("; ");
}

describe("the shield's corpora", () => {
  it(`passes every real request (${benign.length})`, async () => {
    const refused: string[] = [];
    for (const [i, item] of benign.entries()) {
      const ip = `192.0.2.${(i % 250) + 1}`;
      const r = await send(item, ip);
      if (r.status === 403 || r.status === 400)
        refused.push(`${item.name} -> ${r.status} ${r.body}`);
    }
    if (refused.length > 0 && CRS_ON) {
      await new Promise((r) => setTimeout(r, 2_000)); // the forwarder
      for (const [i, item] of benign.entries()) {
        const hit = refused.find((x) => x.startsWith(item.name));
        if (hit)
          refused[refused.indexOf(hit)] = `${hit} [${await rulesFor(`192.0.2.${(i % 250) + 1}`)}]`;
      }
    }
    expect(refused, refused.join("\n")).toEqual([]);
  }, 120_000);

  it(`${CRS_ON && MODE === "enforce" ? "blocks" : "records"} every attack (${attacks.length})`, async () => {
    const wrong: string[] = [];
    const ips: string[] = [];
    for (const [i, item] of attacks.entries()) {
      const ip = `203.0.113.${100 + i}`;
      ips.push(ip);
      await redis.del(`strikes:${ip}`, `ban:ip:${ip}`);
      const r = await send(item, ip);
      if (CRS_ON && MODE === "enforce") {
        if (r.status !== 403 || JSON.parse(r.body).error !== "blocked")
          wrong.push(`${item.name} -> ${r.status} ${r.body.slice(0, 80)}`);
      } else if (r.status !== 200) wrong.push(`${item.name} -> ${r.status}`);
    }
    expect(wrong, wrong.join("\n")).toEqual([]);
    if (CRS_ON && MODE === "enforce") return;
    // Observe: each attack reached the event log as a shield, honeypot or scanner event.
    await new Promise((r) => setTimeout(r, 3_000));
    const rows = await redis.xrevrange("sec:events", "+", "-", "COUNT", 5000);
    const seen = new Set(
      rows
        .map(([, f]) => Object.fromEntries(f.flatMap((v, i) => (i % 2 ? [] : [[v, f[i + 1]!]]))))
        .filter(
          (e) => ["shield", "honeypot", "scanner"].includes(e.kind!) && e.status === "would_block",
        )
        .map((e) => e.ip),
    );
    const unseen = attacks.filter((_, i) => !seen.has(ips[i]!)).map((a) => a.name);
    expect(unseen, unseen.join("\n")).toEqual([]);
  }, 120_000);
});
