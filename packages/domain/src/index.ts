// Shared domain surface: the program IDL, PDAs, instruction builders, the oracle
// attestation helper, and the client safe constants (spec 0001). The engine, the
// web server, scripts, and the LiteSVM tests all import from here.
export const DOMAIN = "gev-domain";

// client.ts re-exports constants.ts and attestation.ts, so one star is enough.
export * from "./program/client";
export type { Market } from "./program/types";
