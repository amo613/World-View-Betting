// Program errors are translated ONCE, on the server (TikTok Battle Bet parity,
// lib/program-error.ts there): the simulation log of a web3.js
// SendTransactionError (Anchor's "Error Code: X. Error Number: N. Error Message:
// M."), the on chain error from confirmByPolling ({"Custom": N}), an Anchor
// account constraint failure, and the SPL token log for too little tUSDC all
// become `{ code, message }`. Names come from the IDL; the client picks a
// sentence by `code` only (features/account/tx-errors.ts), never by regex on
// error text in the browser.
import { MARKET_IDL } from "@gev/domain/program";

export interface ProgramFailure {
  /** IDL name (NotTradable), an Anchor framework name (AccountNotInitialized), or TokenInsufficientFunds / InsufficientSol. */
  code: string;
  message: string;
}

const idlErrors = (MARKET_IDL as { errors: { code: number; name: string; msg: string }[] }).errors;
const byNumber = new Map(idlErrors.map((e) => [e.code, e]));
const byName = new Map(idlErrors.map((e) => [e.name, e]));

/** Anchor framework errors the trade and session paths can hit (anchor-lang error codes). */
const ANCHOR: Record<number, { name: string; msg: string }> = {
  3012: {
    name: "AccountNotInitialized",
    msg: "The program expected this account to be already initialized",
  },
  2006: { name: "ConstraintSeeds", msg: "A seeds constraint was violated" },
  2003: { name: "ConstraintRaw", msg: "A raw constraint was violated" },
  2012: { name: "ConstraintAddress", msg: "An address constraint was violated" },
  1: { name: "InsufficientFunds", msg: "Insufficient funds" },
};

const fromLine = (line: string): ProgramFailure | null => {
  const m = /Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*?)\.?$/.exec(line);
  if (m) return { code: m[1]!, message: byName.get(m[1]!)?.msg ?? m[3]! };
  if (/Error: insufficient funds/.test(line))
    return { code: "TokenInsufficientFunds", message: "Not enough tUSDC in the wallet" };
  return null;
};

const fromCustom = (n: number): ProgramFailure | null => {
  const idl = byNumber.get(n);
  if (idl) return { code: idl.name, message: idl.msg };
  const anchor = ANCHOR[n];
  return anchor ? { code: anchor.name, message: anchor.msg } : null;
};

/** null when the error is not a program error (network, blockhash, confirmation); the caller rethrows. */
export const programFailureOf = (err: unknown): ProgramFailure | null => {
  const e = err as { transactionLogs?: string[]; logs?: string[]; message?: string } | null;
  const logs = e?.transactionLogs ?? e?.logs;
  if (Array.isArray(logs)) {
    for (const line of logs) {
      const f = fromLine(line);
      if (f) return f;
    }
  }
  const message = typeof e?.message === "string" ? e.message : String(err);
  const byCode = /Error Code: (\w+)\./.exec(message);
  if (byCode) return { code: byCode[1]!, message: byName.get(byCode[1]!)?.msg ?? byCode[1]! };
  const custom = /"Custom":\s*(\d+)/.exec(message);
  if (custom) return fromCustom(Number(custom[1]));
  const hex = /custom program error: 0x([0-9a-f]+)/i.exec(message);
  if (hex) return fromCustom(parseInt(hex[1]!, 16));
  if (/Error: insufficient funds/.test(message))
    return { code: "TokenInsufficientFunds", message: "Not enough tUSDC in the wallet" };
  if (
    /insufficient lamports|debit an account but found no record of a prior credit/i.test(message)
  ) {
    return { code: "InsufficientSol", message: "The fee payer has no SOL for the network fee" };
  }
  return null;
};
