// The resolution view over JSON: amounts travel as e6 strings (bigint does not
// serialize), everything else as is.
import type { DisputeView, EvidenceView, ProposalView, ResolutionView } from "./types";

type Json<T> = {
  [K in keyof T]: T[K] extends bigint ? string : T[K] extends bigint | null ? string | null : T[K];
};

export interface ResolutionDto extends Omit<ResolutionView, "proposal" | "dispute"> {
  proposal: Json<ProposalView> | null;
  dispute: Json<DisputeView> | null;
  evidence: EvidenceView[];
}

const opt = (v: string | null): bigint | null => (v === null ? null : BigInt(v));

export function fromDto(d: ResolutionDto): ResolutionView {
  return {
    ...d,
    proposal: d.proposal ? { ...d.proposal, bond: BigInt(d.proposal.bond) } : null,
    dispute: d.dispute
      ? {
          ...d.dispute,
          bond: BigInt(d.dispute.bond),
          payoutDisputer: opt(d.dispute.payoutDisputer),
          payoutProposer: opt(d.dispute.payoutProposer),
          protocolCut: opt(d.dispute.protocolCut),
        }
      : null,
  };
}
