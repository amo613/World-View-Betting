import { describe, expect, it } from "vitest";
import { MAX_BODY_BYTES, checkRpcRequest } from "./rpc-proxy";

const call = (method: string, id = 1) => ({ jsonrpc: "2.0", id, method, params: [] });

describe("the browser RPC proxy passes read methods only", () => {
  it("passes a read call and a small read batch unchanged", () => {
    const one = JSON.stringify(call("getLatestBlockhash"));
    expect(checkRpcRequest(one)).toEqual({ ok: true, body: one });
    const batch = JSON.stringify([
      call("getBalance", 1),
      call("getFeeForMessage", 2),
      call("simulateTransaction", 3),
    ]);
    expect(checkRpcRequest(batch).ok).toBe(true);
  });

  it("refuses sends, airdrops, heavy scans and junk", () => {
    for (const m of ["sendTransaction", "requestAirdrop", "getProgramAccounts"]) {
      expect(checkRpcRequest(JSON.stringify(call(m)))).toMatchObject({ ok: false, status: 403 });
    }
    expect(
      checkRpcRequest(JSON.stringify([call("getBalance"), call("sendTransaction")])),
    ).toMatchObject({ ok: false, status: 403 });
    expect(checkRpcRequest("not json")).toMatchObject({ ok: false, status: 400 });
    expect(checkRpcRequest(JSON.stringify({ id: 1 }))).toMatchObject({ ok: false, status: 400 });
    expect(checkRpcRequest(JSON.stringify([]))).toMatchObject({ ok: false, status: 400 });
    expect(
      checkRpcRequest(JSON.stringify(Array.from({ length: 11 }, (_, i) => call("getSlot", i)))),
    ).toMatchObject({ ok: false, status: 400 });
    expect(checkRpcRequest("x".repeat(MAX_BODY_BYTES + 1))).toMatchObject({
      ok: false,
      status: 413,
    });
  });
});
