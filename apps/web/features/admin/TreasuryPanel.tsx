"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/hud/states";
import { ConfirmDialog } from "./ConfirmDialog";
import { postAdminAction } from "./client";
import type { ReserveView } from "@/lib/reserve";

const usd = (e6: string) =>
  `$${(Number(e6) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

/** The platform's money (spec 0015 AC-8, spec 0018 AC-3): the treasury and the seed
 * reserve read from the chain, the fee split, and the reserve warning; plus the
 * config and oracle key actions (reason, confirm and audit log each). */
export function TreasuryPanel() {
  const [treasury, setTreasury] = useState<ReserveView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [protocolFeeBps, setProtocolFeeBps] = useState("100");
  const [creatorFeeBps, setCreatorFeeBps] = useState("50");
  const [newOraclePubkey, setNewOraclePubkey] = useState("");

  useEffect(() => {
    fetch("/api/admin/treasury")
      .then((res) => res.json() as Promise<{ treasury?: ReserveView; error?: string }>)
      .then((data) =>
        data.treasury ? setTreasury(data.treasury) : setError(data.error ?? "unavailable"),
      )
      .catch(() => setError("unavailable"))
      .finally(() => setLoading(false));
  }, []);

  if (error) return <p className="text-[12px] text-no">Treasury unavailable: {error}.</p>;
  if (loading || !treasury) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-8 w-full" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {treasury.short && (
        <p className="rounded-control border border-no/50 bg-ground p-2 text-[12px] text-no">
          The seed reserve holds {usd(treasury.reserveE6)} but needs {usd(treasury.neededE6)} for
          the next yes/no market and the bonds of {treasury.pendingBonds} optimistic market(s)
          awaiting a proposal. New drafts wait until it refills.
        </p>
      )}
      <dl className="grid grid-cols-3 gap-2 text-[12px]">
        <div className="rounded-control border border-hairline bg-ground p-2">
          <dt className="text-content-faint">Treasury</dt>
          <dd className="text-[15px] font-semibold text-content">{usd(treasury.treasuryE6)}</dd>
        </div>
        <div className="rounded-control border border-hairline bg-ground p-2">
          <dt className="text-content-faint">Seed reserve (target)</dt>
          <dd className="text-[15px] font-semibold text-content">
            {usd(treasury.reserveE6)}{" "}
            <span className="text-[11px] text-content-faint">
              ({usd(treasury.reserveTargetE6)})
            </span>
          </dd>
        </div>
        <div className="rounded-control border border-hairline bg-ground p-2">
          <dt className="text-content-faint">In open pools</dt>
          <dd className="text-[15px] font-semibold text-content">{usd(treasury.totalBookedE6)}</dd>
        </div>
        <div className="col-span-3 rounded-control border border-hairline bg-ground p-2">
          <dt className="text-content-faint">Trading fee and split</dt>
          <dd className="text-content">
            {(treasury.tradingFeeBps / 100).toFixed(2)}%: platform {treasury.feePlatformBps / 100}%,
            pool {treasury.feePoolBps / 100}%, creator {treasury.feeCreatorBps / 100}%
          </dd>
        </div>
      </dl>

      <div className="flex flex-wrap items-end gap-2 border-t border-hairline pt-3">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] uppercase tracking-wider text-content-faint">
            Protocol fee (bps)
          </span>
          <input
            value={protocolFeeBps}
            onChange={(e) => setProtocolFeeBps(e.target.value)}
            inputMode="numeric"
            className="w-24 rounded-control border border-hairline bg-ground px-2 py-1 text-[13px] text-content"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[11px] uppercase tracking-wider text-content-faint">
            Creator fee (bps)
          </span>
          <input
            value={creatorFeeBps}
            onChange={(e) => setCreatorFeeBps(e.target.value)}
            inputMode="numeric"
            className="w-24 rounded-control border border-hairline bg-ground px-2 py-1 text-[13px] text-content"
          />
        </label>
        <ConfirmDialog
          trigger={<Button>Update config</Button>}
          title="Update the fee/share config"
          description="The mainnet switch lives here. This is a money action."
          confirmLabel="Update"
          onConfirm={(reason) =>
            postAdminAction("/api/admin/config", reason, {
              protocolFeeBps: Number(protocolFeeBps),
              creatorFeeBps: Number(creatorFeeBps),
            }).then(() => undefined)
          }
        />
      </div>

      <div className="flex flex-wrap items-end gap-2 border-t border-hairline pt-3">
        <label className="flex flex-1 flex-col gap-1">
          <span className="text-[11px] uppercase tracking-wider text-content-faint">
            New oracle pubkey
          </span>
          <input
            value={newOraclePubkey}
            onChange={(e) => setNewOraclePubkey(e.target.value)}
            placeholder={treasury.oraclePubkey}
            className="rounded-control border border-hairline bg-ground px-2 py-1 text-[13px] text-content"
          />
        </label>
        <ConfirmDialog
          trigger={<Button variant="danger">Rotate oracle key</Button>}
          title="Rotate the oracle signing key"
          description="Resolution attestations will only verify against the new key from then on."
          confirmLabel="Rotate"
          danger
          onConfirm={(reason) =>
            postAdminAction("/api/admin/oracle-key", reason, { newPubkey: newOraclePubkey }).then(
              () => undefined,
            )
          }
        />
      </div>
    </div>
  );
}
