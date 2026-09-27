"use client";
import { useCallback, useEffect, useState } from "react";
import { MODE_FIELDS, type ModeField, type ProtectionMode } from "@gev/domain/protection";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/hud/states";
import type { ProtectionOverview } from "./admin";

const MODE_LABEL: Record<ModeField, string> = {
  web_limits: "Web limits",
  ws_limits: "Socket limits",
  bans: "Bans",
};

const time = (ms: number) => new Date(ms).toLocaleString();

async function send(
  path: string,
  method: "POST" | "DELETE",
  body: unknown,
): Promise<string | null> {
  const r = await fetch(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (!r) return "network error";
  if (r.ok) return null;
  const j = (await r.json().catch(() => ({}))) as { error?: string };
  return j.error ?? `failed (${r.status})`;
}

/** The Protection tab (spec 0020 AC-12): modes, bans, allowlist, top addresses,
 * the day's counts and the latest security events. */
export function ProtectionPanel() {
  const [data, setData] = useState<ProtectionOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState({ kind: "", layer: "", mode: "" });
  const [banIp, setBanIp] = useState("");
  const [banHours, setBanHours] = useState("1");
  const [banReason, setBanReason] = useState("");
  const [allowIp, setAllowIp] = useState("");

  const load = useCallback(() => {
    const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
    fetch(`/api/admin/protection?${q}`)
      .then(async (r) => {
        const j = (await r.json()) as ProtectionOverview & { error?: string };
        if (!r.ok) throw new Error(j.error ?? `failed (${r.status})`);
        setData(j);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [filter]);

  useEffect(load, [load]);

  const act = async (path: string, method: "POST" | "DELETE", body: unknown) => {
    const err = await send(path, method, body);
    setError(err);
    if (!err) load();
  };

  if (!data) {
    return error ? (
      <p className="text-[12px] text-no">Protection unavailable: {error}.</p>
    ) : (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  const input =
    "rounded-control border border-hairline bg-ground px-2 py-1 text-[12px] text-content";

  return (
    <div className="flex flex-col gap-4 text-[12px]">
      {error && <p className="text-no">{error}</p>}
      {!data.redis && (
        <p className="rounded-control border border-no/50 bg-ground p-2 text-no">
          Redis is unavailable: the app limits run in memory per instance and nothing below is live.
        </p>
      )}

      <section className="flex flex-col gap-2">
        <h3 className="font-semibold text-content">Modes</h3>
        <div className="grid grid-cols-3 gap-2">
          {MODE_FIELDS.map((f) => (
            <ModeCard
              key={f}
              label={MODE_LABEL[f]}
              mode={data.modes[f]}
              onSwitch={(m) => act("/api/admin/protection/mode", "POST", { layer: f, mode: m })}
            />
          ))}
        </div>
        <p className="text-content-faint">
          Edge:{" "}
          {data.edge
            ? `${data.edge.edgeMode} (ModSecurity ${data.edge.ruleEngine})`
            : "not reachable"}
          . Switching the edge is a Railway variable change and a redeploy.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="font-semibold text-content">Bans ({data.bans.length})</h3>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act("/api/admin/protection/bans", "POST", {
              ip: banIp,
              hours: Number(banHours),
              reason: banReason,
            });
          }}
        >
          <input
            className={input}
            placeholder="IP or IPv6 /64"
            value={banIp}
            onChange={(e) => setBanIp(e.target.value)}
          />
          <input
            className={`${input} w-16`}
            type="number"
            min={1}
            max={720}
            value={banHours}
            onChange={(e) => setBanHours(e.target.value)}
            aria-label="Hours"
          />
          <input
            className={`${input} flex-1`}
            placeholder="Reason"
            value={banReason}
            onChange={(e) => setBanReason(e.target.value)}
          />
          <Button variant="danger" type="submit" disabled={!banIp}>
            Ban
          </Button>
        </form>
        {data.bans.map((b) => (
          <div
            key={b.ip}
            className="flex items-center justify-between rounded-control border border-hairline bg-ground p-2"
          >
            <span>
              <span className="font-mono text-content">{b.ip}</span>{" "}
              <span className="text-content-faint">
                until {time(b.end * 1000)}, level {b.level}, {b.source}
                {b.reason ? `: ${b.reason}` : ""}
              </span>
            </span>
            <Button onClick={() => act("/api/admin/protection/bans", "DELETE", { ip: b.ip })}>
              Unban
            </Button>
          </div>
        ))}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="font-semibold text-content">Allowlist ({data.allowlist.length})</h3>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act("/api/admin/protection/allow", "POST", { ip: allowIp });
          }}
        >
          <input
            className={`${input} flex-1`}
            placeholder="IP or IPv6 /64"
            value={allowIp}
            onChange={(e) => setAllowIp(e.target.value)}
          />
          <Button type="submit" disabled={!allowIp}>
            Allow
          </Button>
        </form>
        {data.allowlist.map((ip) => (
          <div key={ip} className="flex items-center justify-between">
            <span className="font-mono text-content">{ip}</span>
            <Button onClick={() => act("/api/admin/protection/allow", "DELETE", { ip })}>
              Remove
            </Button>
          </div>
        ))}
      </section>

      <div className="grid grid-cols-2 gap-4">
        <section className="flex flex-col gap-1">
          <h3 className="font-semibold text-content">Top addresses today</h3>
          {data.top.length === 0 && <p className="text-content-faint">None.</p>}
          {data.top.map((t) => (
            <div key={t.ip} className="flex justify-between font-mono">
              <span>{t.ip}</span>
              <span>{t.hits}</span>
            </div>
          ))}
        </section>
        <section className="flex flex-col gap-1">
          <h3 className="font-semibold text-content">Counts today</h3>
          {data.counts.length === 0 && <p className="text-content-faint">None.</p>}
          {data.counts.map((c) => (
            <div key={`${c.rule}|${c.cls}|${c.status}`} className="flex justify-between">
              <span>
                {c.rule}{" "}
                <span className="text-content-faint">
                  {c.cls} {c.status}
                </span>
              </span>
              <span className="font-mono">{c.count}</span>
            </div>
          ))}
        </section>
      </div>

      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold text-content">Latest events ({data.events.length})</h3>
          {(["kind", "layer", "mode"] as const).map((k) => (
            <input
              key={k}
              className={`${input} w-24`}
              placeholder={k}
              value={filter[k]}
              onChange={(e) => setFilter((f) => ({ ...f, [k]: e.target.value.trim() }))}
            />
          ))}
          <Button onClick={load}>Refresh</Button>
        </div>
        <div className="max-h-80 overflow-auto rounded-control border border-hairline">
          <table className="w-full text-left">
            <thead className="sticky top-0 bg-surface text-content-faint">
              <tr>
                <th className="p-1">Time</th>
                <th className="p-1">Kind</th>
                <th className="p-1">Layer</th>
                <th className="p-1">Mode</th>
                <th className="p-1">IP</th>
                <th className="p-1">Rule</th>
                <th className="p-1">Route</th>
              </tr>
            </thead>
            <tbody>
              {data.events.map((e) => (
                <tr key={e.id} className="border-t border-hairline">
                  <td className="p-1 whitespace-nowrap">{time(e.ts)}</td>
                  <td className="p-1">{e.kind}</td>
                  <td className="p-1">{e.layer}</td>
                  <td className="p-1">{e.mode}</td>
                  <td className="p-1 font-mono">{e.ip}</td>
                  <td className="p-1">{e.rule}</td>
                  <td className="p-1 font-mono">{e.route}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function ModeCard({
  label,
  mode,
  onSwitch,
}: {
  label: string;
  mode: ProtectionMode;
  onSwitch: (m: ProtectionMode) => void;
}) {
  const next: ProtectionMode = mode === "observe" ? "enforce" : "observe";
  return (
    <div className="flex flex-col gap-1 rounded-control border border-hairline bg-ground p-2">
      <span className="text-content-faint">{label}</span>
      <span className={mode === "enforce" ? "font-semibold text-no" : "font-semibold text-content"}>
        {mode}
      </span>
      <Button
        variant={next === "enforce" ? "danger" : "ghost"}
        onClick={() => {
          if (window.confirm(`Switch ${label} to ${next}?`)) onSwitch(next);
        }}
      >
        Switch to {next}
      </Button>
    </div>
  );
}
