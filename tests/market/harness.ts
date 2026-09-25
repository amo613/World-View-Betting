// LiteSVM harness: the built program runs in-process with a deterministic clock;
// transactions are built with web3.js v1 and adapted for LiteSVM. Reused from
// TikTok-Battle-Bet / Solana-Stock-Comparison.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ACCOUNT_SIZE,
  AccountLayout,
  MINT_SIZE,
  MintLayout,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import type { Address, Lamports } from "@solana/kit";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import {
  MARKET_IDL,
  MARKET_PROGRAM_ID,
  big,
  bn,
  createMarketProgram,
  type MarketProgram,
} from "../../packages/domain/src/program/client";

export { big, bn };

const SO_PATH = fileURLToPath(new URL("../../target/deploy/market.so", import.meta.url));
const addr = (k: PublicKey) => k.toBase58() as Address;

export const START_TS = 1_800_000_000;

export class Harness {
  readonly svm: LiteSVM;
  readonly payer: Keypair;
  readonly program: MarketProgram;
  readonly usdcMint: Keypair;

  constructor() {
    if (!existsSync(SO_PATH))
      throw new Error(`program not built: ${SO_PATH} is missing, run \`anchor build\` (DEPLOY.md)`);
    this.svm = new LiteSVM();
    this.svm.addProgramFromFile(addr(MARKET_PROGRAM_ID), SO_PATH);
    this.payer = Keypair.generate();
    this.airdrop(this.payer.publicKey, 1_000);
    this.program = createMarketProgram(new Connection("http://127.0.0.1:8899"), this.payer);
    this.setClock(START_TS);
    this.usdcMint = Keypair.generate();
    const mintData = Buffer.alloc(MINT_SIZE);
    MintLayout.encode(
      {
        mintAuthorityOption: 1,
        mintAuthority: this.payer.publicKey,
        supply: 0n,
        decimals: 6,
        isInitialized: true,
        freezeAuthorityOption: 0,
        freezeAuthority: PublicKey.default,
      },
      mintData,
    );
    this.setAccount(this.usdcMint.publicKey, MINT_SIZE, TOKEN_PROGRAM_ID, mintData);
  }

  now(): number {
    return Number(this.svm.getClock().unixTimestamp);
  }

  setClock(unixTs: number) {
    const clock = this.svm.getClock();
    clock.unixTimestamp = BigInt(unixTs);
    this.svm.setClock(clock);
  }

  warp(seconds: number) {
    this.setClock(this.now() + seconds);
  }

  airdrop(to: PublicKey, sol: number) {
    this.svm.airdrop(addr(to), BigInt(Math.round(sol * LAMPORTS_PER_SOL)) as Lamports);
  }

  private setAccount(address: PublicKey, size: number, owner: PublicKey, data: Buffer) {
    this.svm.setAccount({
      address: addr(address),
      lamports: this.svm.minimumBalanceForRentExemption(BigInt(size)) as Lamports,
      data: new Uint8Array(data),
      programAddress: addr(owner),
      executable: false,
      space: BigInt(size),
    });
  }

  /** New user with SOL + a tUSDC ATA holding `usdc` whole tokens. */
  user(usdc: number): { keypair: Keypair; usdc: PublicKey } {
    const keypair = Keypair.generate();
    this.airdrop(keypair.publicKey, 10);
    return { keypair, usdc: this.tokenAccount(keypair.publicKey, BigInt(usdc) * 1_000_000n) };
  }

  tokenAccount(
    owner: PublicKey,
    amount: bigint,
    delegate?: PublicKey,
    delegatedAmount = 0n,
  ): PublicKey {
    const address = getAssociatedTokenAddressSync(this.usdcMint.publicKey, owner, true);
    const data = Buffer.alloc(ACCOUNT_SIZE);
    AccountLayout.encode(
      {
        mint: this.usdcMint.publicKey,
        owner,
        amount,
        delegateOption: delegate ? 1 : 0,
        delegate: delegate ?? PublicKey.default,
        state: 1,
        isNativeOption: 0,
        isNative: 0n,
        delegatedAmount,
        closeAuthorityOption: 0,
        closeAuthority: PublicKey.default,
      },
      data,
    );
    this.setAccount(address, ACCOUNT_SIZE, TOKEN_PROGRAM_ID, data);
    return address;
  }

  tokenBalance(tokenAccount: PublicKey): bigint {
    const acc = this.svm.getAccount(addr(tokenAccount));
    if (!acc?.exists || acc.data.length === 0) return 0n;
    return AccountLayout.decode(Buffer.from(acc.data)).amount;
  }

  /** The raw bytes of a program account (discriminator included). */
  rawData(address: PublicKey): Uint8Array {
    const acc = this.svm.getAccount(addr(address));
    if (!acc?.exists) throw new Error(`${address.toBase58()} does not exist`);
    return new Uint8Array(acc.data);
  }

  /** Overwrite a program account's bytes in place (same owner, lamports and size). */
  writeRawData(address: PublicKey, data: Uint8Array) {
    const acc = this.svm.getAccount(addr(address));
    if (!acc?.exists) throw new Error(`${address.toBase58()} does not exist`);
    if (data.length !== acc.data.length)
      throw new Error(`size mismatch: ${data.length} vs ${acc.data.length}`);
    this.svm.setAccount({ ...acc, data });
  }

  exists(address: PublicKey): boolean {
    const acc = this.svm.getAccount(addr(address));
    return !!acc?.exists && acc.data.length > 0;
  }

  account<T = Record<string, unknown>>(name: string, address: PublicKey): T {
    const acc = this.svm.getAccount(addr(address));
    if (!acc?.exists) throw new Error(`${name} ${address.toBase58()} does not exist`);
    return this.program.coder.accounts.decode(name, Buffer.from(acc.data)) as T;
  }

  accountsOf<T = Record<string, unknown>>(name: string): T[] {
    const entry = MARKET_IDL.accounts.find((a) => a.name.toLowerCase() === name.toLowerCase());
    if (!entry) throw new Error(`unknown account type ${name}`);
    const want = Buffer.from(entry.discriminator);
    return this.svm
      .getProgramAccounts(addr(MARKET_PROGRAM_ID))
      .filter((a) => Buffer.from(a.data.subarray(0, 8)).equals(want))
      .map((a) => this.program.coder.accounts.decode(name, Buffer.from(a.data)) as T);
  }

  /** Signs (first signer pays) and runs; throws with logs on failure. */
  send(ixs: TransactionInstruction[], signers: [Keypair, ...Keypair[]]): string[] {
    this.svm.expireBlockhash();
    const tx = new Transaction();
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs);
    tx.recentBlockhash = this.svm.latestBlockhash();
    tx.feePayer = signers[0].publicKey;
    tx.sign(...signers);
    const kitTx = {
      messageBytes: new Uint8Array(tx.serializeMessage()),
      signatures: Object.fromEntries(
        tx.signatures.map((s) => [
          s.publicKey.toBase58(),
          s.signature ? new Uint8Array(s.signature) : null,
        ]),
      ),
    };
    const result = this.svm.sendTransaction(kitTx as never);
    if (result instanceof FailedTransactionMetadata) {
      throw new Error(`tx failed: ${result.err()}\n${result.meta().logs().join("\n")}`);
    }
    return result.logs();
  }

  /** Compute units of the last tx from the logs ("consumed N of M"). */
  static cuFromLogs(logs: string[]): number {
    for (const l of logs) {
      const m = /consumed (\d+) of \d+ compute units/.exec(l);
      if (m && l.includes(MARKET_PROGRAM_ID.toBase58())) return Number(m[1]);
    }
    return -1;
  }

  expectError(code: string, run: () => unknown) {
    try {
      run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes(`Error Code: ${code}.`)) return;
      throw new Error(`expected ${code}, got:\n${msg}`);
    }
    throw new Error(`expected error ${code}, but the transaction succeeded`);
  }
}
