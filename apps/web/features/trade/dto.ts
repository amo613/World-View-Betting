// JSON-safe transport for MarketView: bigints cross the API as strings and are
// rebuilt on the client. Keeps the wire format explicit (no BigInt in JSON).
import type { Settlement } from "@gev/domain/pool";
import type { MarketInfo, MarketView } from "./types";

interface SettlementDto {
  payoutMode: number;
  winPot: string;
  winDivisor: string;
  refundPot: string;
  refundDivisor: string;
  seedDue: string;
}

export interface MarketViewDto {
  marketId: string;
  title: string;
  subtitle?: string;
  status: number;
  holdKind: number;
  resolutionMode: number;
  winningOutcome?: number;
  outcomeLabels: string[];
  q: string[];
  poolAmount: string;
  bonusAmount: string;
  seedShares: string;
  costBasisTotal: string;
  settlement?: SettlementDto;
  resolveAt: number;
  openedTs: number;
  tradingClosesAt: number;
  latitude?: number;
  longitude?: number;
  positions: { outcome: number; shares: string; costBasis: string }[];
  info?: MarketInfoDto;
}

type MarketInfoDto = Omit<MarketInfo, "volume24h" | "volume6h"> & {
  volume24h: string;
  volume6h: string;
};

const settlementToDto = (s: Settlement): SettlementDto => ({
  payoutMode: s.payoutMode,
  winPot: s.winPot.toString(),
  winDivisor: s.winDivisor.toString(),
  refundPot: s.refundPot.toString(),
  refundDivisor: s.refundDivisor.toString(),
  seedDue: s.seedDue.toString(),
});

const settlementFromDto = (s: SettlementDto): Settlement => ({
  payoutMode: s.payoutMode,
  winPot: BigInt(s.winPot),
  winDivisor: BigInt(s.winDivisor),
  refundPot: BigInt(s.refundPot),
  refundDivisor: BigInt(s.refundDivisor),
  seedDue: BigInt(s.seedDue),
});

export const toDto = (m: MarketView): MarketViewDto => ({
  marketId: m.marketId,
  title: m.title,
  subtitle: m.subtitle,
  status: m.status,
  holdKind: m.holdKind,
  resolutionMode: m.resolutionMode,
  winningOutcome: m.winningOutcome,
  outcomeLabels: m.outcomeLabels,
  q: m.q.map(String),
  poolAmount: m.poolAmount.toString(),
  bonusAmount: m.bonusAmount.toString(),
  seedShares: m.seedShares.toString(),
  costBasisTotal: m.costBasisTotal.toString(),
  settlement: m.settlement ? settlementToDto(m.settlement) : undefined,
  resolveAt: m.resolveAt,
  openedTs: m.openedTs,
  tradingClosesAt: m.tradingClosesAt,
  latitude: m.latitude,
  longitude: m.longitude,
  positions: m.positions.map((p) => ({
    outcome: p.outcome,
    shares: p.shares.toString(),
    costBasis: p.costBasis.toString(),
  })),
  info: m.info
    ? { ...m.info, volume24h: m.info.volume24h.toString(), volume6h: m.info.volume6h.toString() }
    : undefined,
});

export const fromDto = (d: MarketViewDto): MarketView => ({
  marketId: d.marketId,
  title: d.title,
  subtitle: d.subtitle,
  status: d.status,
  holdKind: d.holdKind ?? 0,
  resolutionMode: d.resolutionMode ?? 0,
  winningOutcome: d.winningOutcome,
  outcomeLabels: d.outcomeLabels,
  q: d.q.map((s) => BigInt(s)),
  poolAmount: BigInt(d.poolAmount),
  bonusAmount: BigInt(d.bonusAmount),
  seedShares: BigInt(d.seedShares),
  costBasisTotal: BigInt(d.costBasisTotal),
  settlement: d.settlement ? settlementFromDto(d.settlement) : undefined,
  resolveAt: d.resolveAt,
  openedTs: d.openedTs ?? 0,
  tradingClosesAt: d.tradingClosesAt ?? 0,
  latitude: d.latitude,
  longitude: d.longitude,
  positions: d.positions.map((p) => ({
    outcome: p.outcome,
    shares: BigInt(p.shares),
    costBasis: BigInt(p.costBasis),
  })),
  info: d.info
    ? { ...d.info, volume24h: BigInt(d.info.volume24h), volume6h: BigInt(d.info.volume6h ?? "0") }
    : undefined,
});
