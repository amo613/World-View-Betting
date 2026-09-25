import { describe, expect, it } from "vitest";
import { programFailureOf } from "./program-error";

describe("programFailureOf (server side program error translation)", () => {
  it("reads an Anchor error line from the simulation logs and prefers the IDL text", () => {
    const err = Object.assign(new Error("Simulation failed"), {
      transactionLogs: [
        "Program log: Instruction: Buy",
        "Program log: AnchorError occurred. Error Code: NotTradable. Error Number: 6005. Error Message: Market is not tradable.",
      ],
    });
    expect(programFailureOf(err)).toEqual({
      code: "NotTradable",
      message: "Market is not tradable",
    });
  });

  it("maps an on chain custom error number to the IDL name", () => {
    expect(
      programFailureOf(new Error('transaction failed: {"InstructionError":[0,{"Custom":6019}]}')),
    ).toEqual({ code: "SessionExpired", message: "Session expired" });
    expect(programFailureOf(new Error("failed: custom program error: 0x1779"))).toEqual({
      code: "SharesBelowMinimum",
      message: "Shares out below minimum",
    });
    expect(programFailureOf(new Error('{"InstructionError":[0,{"Custom":6013}]}'))).toEqual({
      code: "ReserveLow",
      message: "Seed reserve cannot cover this",
    });
  });

  it("names the Anchor framework errors the session path hits", () => {
    expect(programFailureOf(new Error('{"InstructionError":[0,{"Custom":3012}]}'))?.code).toBe(
      "AccountNotInitialized",
    );
    expect(
      programFailureOf(
        new Error(
          "Error Code: AccountNotInitialized. Error Number: 3012. Error Message: The program expected this account to be already initialized.",
        ),
      )?.code,
    ).toBe("AccountNotInitialized");
  });

  it("recognises too little tUSDC and a fee payer without SOL", () => {
    expect(programFailureOf({ logs: ["Program log: Error: insufficient funds"] })?.code).toBe(
      "TokenInsufficientFunds",
    );
    expect(
      programFailureOf(
        new Error(
          "Transaction simulation failed: Attempt to debit an account but found no record of a prior credit.",
        ),
      )?.code,
    ).toBe("InsufficientSol");
  });

  it("returns null for anything that is not a program error", () => {
    expect(programFailureOf(new Error("Blockhash not found"))).toBeNull();
    expect(programFailureOf(new Error("fetch failed"))).toBeNull();
  });
});
