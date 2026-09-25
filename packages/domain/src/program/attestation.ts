// Oracle signed messages (spec 0004 AC-6, spec 0017 AC-13): the oracle signs with
// an Ed25519 key, the engine puts the Ed25519 program instruction directly before
// `resolve` or `propose_outcome`, and the program checks it (utils/attestation.rs).
// The resolution message is domain "GEVATT1" || program_id || market ||
// winning_outcome || observed_value || observed_at; the proposal message is
// "GEVPROP1" || program_id || market || round || outcome || observed_value ||
// evidence_hash. Both byte layouts are a contract with attestation.rs.
import { ed25519 } from "@noble/curves/ed25519";
import { Ed25519Program, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { MARKET_PROGRAM_ADDRESS } from "./constants";

export const ATTEST_DOMAIN = Buffer.from("GEVATT1", "ascii"); // 7 bytes
export const ATTEST_MESSAGE_LEN = 7 + 32 + 32 + 1 + 8 + 8; // 88

export interface Attestation {
  market: PublicKey;
  /** 0 (outcome A) or 1 (outcome B). */
  winningOutcome: number;
  /** The resolving value from the data source (i64). */
  observedValue: bigint;
  /** Unix seconds the value was observed (i64). */
  observedAt: number;
}

/** The exact bytes the oracle signs. `programId` defaults to the deployed program. */
export const encodeAttestationMessage = (
  a: Attestation,
  programId = new PublicKey(MARKET_PROGRAM_ADDRESS),
): Buffer => {
  const b = Buffer.alloc(ATTEST_MESSAGE_LEN);
  let o = 0;
  o += ATTEST_DOMAIN.copy(b, o);
  o += programId.toBuffer().copy(b, o);
  o += a.market.toBuffer().copy(b, o);
  b.writeUInt8(a.winningOutcome, o);
  o += 1;
  b.writeBigInt64LE(a.observedValue, o);
  o += 8;
  b.writeBigInt64LE(BigInt(a.observedAt), o);
  return b;
};

export interface SignedAttestation {
  attestation: Attestation;
  message: Buffer;
  /** 64 byte Ed25519 signature over `message`. */
  signature: Uint8Array;
  /** 32 byte signer pubkey; the program requires config.oracle_pubkey. */
  signer: Uint8Array;
}

/** Sign with the 64 byte secret key of a web3.js keypair (seed = first 32 bytes). */
export const signAttestation = (
  a: Attestation,
  oracleSecretKey: Uint8Array,
  programId = new PublicKey(MARKET_PROGRAM_ADDRESS),
): SignedAttestation => {
  const seed = oracleSecretKey.slice(0, 32);
  const message = encodeAttestationMessage(a, programId);
  return {
    attestation: a,
    message,
    signature: ed25519.sign(message, seed),
    signer: ed25519.getPublicKey(seed),
  };
};

export const verifyAttestation = (s: SignedAttestation): boolean =>
  ed25519.verify(s.signature, s.message, s.signer);

/** The Ed25519 program instruction that must sit directly before `resolve` or `propose_outcome`. */
export const attestationIx = (
  s: Pick<SignedAttestation, "message" | "signature" | "signer">,
): TransactionInstruction =>
  Ed25519Program.createInstructionWithPublicKey({
    publicKey: s.signer,
    message: s.message,
    signature: s.signature,
  });

export const PROPOSE_DOMAIN = Buffer.from("GEVPROP1", "ascii"); // 8 bytes
export const PROPOSE_MESSAGE_LEN = 8 + 32 + 32 + 4 + 1 + 8 + 32; // 117

export interface ProposalAttestation {
  market: PublicKey;
  /** The proposal round (Market.proposal_round at proposal time, u32). */
  round: number;
  outcome: number;
  /** The value the agent computed (i64). */
  observedValue: bigint;
  /** sha256 of the evidence bundle (spec 0017 "Evidence bundle hash"), 32 bytes. */
  evidenceHash: Uint8Array;
}

/** The exact bytes the oracle signs for a proposal. */
export const encodeProposalMessage = (
  a: ProposalAttestation,
  programId = new PublicKey(MARKET_PROGRAM_ADDRESS),
): Buffer => {
  if (a.evidenceHash.length !== 32) throw new Error("evidence hash must be 32 bytes");
  const b = Buffer.alloc(PROPOSE_MESSAGE_LEN);
  let o = 0;
  o += PROPOSE_DOMAIN.copy(b, o);
  o += programId.toBuffer().copy(b, o);
  o += a.market.toBuffer().copy(b, o);
  b.writeUInt32LE(a.round, o);
  o += 4;
  b.writeUInt8(a.outcome, o);
  o += 1;
  b.writeBigInt64LE(a.observedValue, o);
  o += 8;
  Buffer.from(a.evidenceHash).copy(b, o);
  return b;
};

/** Sign a proposal with the oracle's 64 byte secret key; `attestationIx` wraps the result. */
export const signProposal = (
  a: ProposalAttestation,
  oracleSecretKey: Uint8Array,
  programId = new PublicKey(MARKET_PROGRAM_ADDRESS),
): { message: Buffer; signature: Uint8Array; signer: Uint8Array } => {
  const seed = oracleSecretKey.slice(0, 32);
  const message = encodeProposalMessage(a, programId);
  return { message, signature: ed25519.sign(message, seed), signer: ed25519.getPublicKey(seed) };
};

/** Wire form (engine endpoint, web route): bigint as string, signature base64, signer base58. */
export interface SignedAttestationWire {
  market: string;
  winningOutcome: number;
  observedValue: string;
  observedAt: number;
  signature: string;
  signer: string;
}

export const toWire = (s: SignedAttestation): SignedAttestationWire => ({
  market: s.attestation.market.toBase58(),
  winningOutcome: s.attestation.winningOutcome,
  observedValue: s.attestation.observedValue.toString(),
  observedAt: s.attestation.observedAt,
  signature: Buffer.from(s.signature).toString("base64"),
  signer: new PublicKey(s.signer).toBase58(),
});

export const fromWire = (
  w: SignedAttestationWire,
  programId = new PublicKey(MARKET_PROGRAM_ADDRESS),
): SignedAttestation => {
  const attestation: Attestation = {
    market: new PublicKey(w.market),
    winningOutcome: w.winningOutcome,
    observedValue: BigInt(w.observedValue),
    observedAt: w.observedAt,
  };
  return {
    attestation,
    message: encodeAttestationMessage(attestation, programId),
    signature: Uint8Array.from(Buffer.from(w.signature, "base64")),
    signer: new PublicKey(w.signer).toBytes(),
  };
};
