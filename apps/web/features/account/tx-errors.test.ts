import { describe, expect, it } from "vitest";
import { TxError, explainTxError } from "./tx-errors";

describe("explainTxError", () => {
  it("chooses the sentence by the program error code, never by the text", () => {
    expect(explainTxError(new TxError("weird raw text", "NotTradable"))).toMatch(
      /halted or closed/,
    );
    expect(explainTxError(new TxError("x", "TradeTooSmall"))).toMatch(/minimum of 0.01/);
    expect(explainTxError(new TxError("x", "AccountNotInitialized"))).toMatch(
      /does not exist on chain/,
    );
    expect(explainTxError(new TxError("x", "InsufficientSol"))).toMatch(/no SOL/);
  });

  it("keeps an unknown code's server message as a sentence", () => {
    expect(explainTxError(new TxError("Something new", "SomethingNew"))).toBe("Something new.");
  });

  it("explains the blockhash and confirmation cases from the server messages", () => {
    expect(explainTxError(new Error("Blockhash not found"))).toMatch(/expired before it was sent/);
    expect(explainTxError(new Error("Transaction not confirmed within 60 s"))).toMatch(
      /taking too long/,
    );
  });
});
