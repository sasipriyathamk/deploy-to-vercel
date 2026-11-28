import { describe, expect, it } from "vitest";
import { PROGRAMS } from "@/lib/logic/venue";
import {
  WSOL_MINT,
  classifyTrade,
  normalizeHelius,
  normalizeRpc,
  shouldDiscoverToken,
  type RpcTransaction,
} from "@/lib/logic/parse";

const wallet = "STorreSu8X6yPLmiEScNHSGDinqV7j84hWjmvH9SPwk";
const meme = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

describe("helius buy parse", () => {
  it("records a pump.fun buy and ignores the wrapped SOL leg", () => {
    const event = normalizeHelius(
      {
        signature: "sig-buy",
        slot: 10,
        timestamp: 1_700_000_000,
        source: "PUMP_FUN",
        feePayer: wallet,
        transactionError: null,
        instructions: [{ programId: "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P" }],
        accountData: [
          {
            account: wallet,
            nativeBalanceChange: -500_000_000,
            tokenBalanceChanges: [],
          },
          {
            account: "token-account",
            nativeBalanceChange: 0,
            tokenBalanceChanges: [
              {
                mint: meme,
                userAccount: wallet,
                rawTokenAmount: { tokenAmount: "1000000", decimals: 6 },
              },
              {
                mint: "So11111111111111111111111111111111111111112",
                userAccount: wallet,
                rawTokenAmount: { tokenAmount: "-200000000", decimals: 9 },
              },
            ],
          },
        ],
      },
      new Set([wallet]),
    );
    expect(event?.mint).toBe(meme);
    expect(event?.side).toBe("buy");
    expect(event?.solDelta).toBeCloseTo(-0.5);
    expect(event?.venue.venue).toBe("pump.fun");
    expect(event && shouldDiscoverToken(event, new Set([wallet]))).toBe(true);
  });

  it("stores failed transactions without discovering a token", () => {
    const event = normalizeHelius(
      {
        signature: "sig-fail",
        feePayer: wallet,
        transactionError: { InstructionError: [0, "Custom"] },
        accountData: [
          {
            account: wallet,
            nativeBalanceChange: -5000,
            tokenBalanceChanges: [
              {
                mint: meme,
                userAccount: wallet,
                rawTokenAmount: { tokenAmount: "10", decimals: 6 },
              },
            ],
          },
        ],
      },
      new Set([wallet]),
    );
    expect(event?.err).toBe(true);
    expect(event && shouldDiscoverToken(event, new Set([wallet]))).toBe(false);
  });
});

function versionedSwap(input: {
  side: "buy" | "sell";
  programId: string;
  programIndex?: boolean;
  feeOnlySol?: boolean;
  wsolOut?: boolean;
}): RpcTransaction {
  const tokenIn = input.side === "buy";
  const preToken = tokenIn ? "0" : "5000000";
  const postToken = tokenIn ? "2500000" : "1000000";
  const preSol = input.feeOnlySol ? 1_000_000_000 : tokenIn ? 2_000_000_000 : 1_000_000_000;
  const postSol = input.feeOnlySol ? 999_995_000 : tokenIn ? 1_500_000_000 : 1_400_000_000;
  const keys = input.programIndex
    ? [{ pubkey: input.programId }, { pubkey: wallet }]
    : [{ pubkey: wallet }, { pubkey: input.programId }];
  const walletIndex = input.programIndex ? 1 : 0;
  return {
    slot: 20,
    blockTime: 1_700_000_100,
    version: 0,
    meta: {
      err: null,
      preBalances: input.programIndex ? [0, preSol] : [preSol, 0],
      postBalances: input.programIndex ? [0, postSol] : [postSol, 0],
      loadedAddresses: input.programIndex ? { writable: [wallet], readonly: [] } : { writable: [], readonly: [] },
      preTokenBalances: [
        {
          owner: wallet,
          mint: meme,
          accountIndex: walletIndex,
          uiTokenAmount: { uiAmount: null, amount: preToken, decimals: 6 },
        },
        ...(input.wsolOut
          ? [{ owner: wallet, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 1, decimals: 9, amount: "1000000000" } }]
          : []),
      ],
      postTokenBalances: [
        {
          owner: wallet,
          mint: meme,
          accountIndex: walletIndex,
          uiTokenAmount: { uiAmount: null, uiAmountString: tokenIn ? "2.5" : "1", amount: postToken, decimals: 6 },
        },
        ...(input.wsolOut
          ? [{ owner: wallet, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 0.2, decimals: 9, amount: "200000000" } }]
          : []),
      ],
      innerInstructions: [],
    },
    transaction: {
      signatures: ["sig-v0"],
      message: {
        accountKeys: input.programIndex ? [{ pubkey: input.programId }] : keys,
        instructions: input.programIndex ? [{ programIdIndex: 0 }] : [{ programId: input.programId }],
      },
    },
  };
}

describe("versioned balance deltas", () => {
  it("reads a v0 pump.fun buy from raw amounts when uiAmount is null", () => {
    const event = normalizeRpc(versionedSwap({ side: "buy", programId: PROGRAMS.pumpFun, programIndex: true }), wallet, "sig-v0");
    expect(event?.side).toBe("buy");
    expect(event?.mint).toBe(meme);
    expect(event?.tokenDelta).toBeCloseTo(2.5);
    expect(event?.solDelta).toBeCloseTo(-0.5);
    expect(event?.venue.venue).toBe("pump.fun");
    expect(event?.tokenAfter).toBeCloseTo(2.5);
    expect(event && shouldDiscoverToken(event, new Set([wallet]))).toBe(true);
  });

  it("reads quick sells on PumpSwap, Raydium, and Meteora", () => {
    for (const [programId, venue] of [
      [PROGRAMS.pumpAmm, "pump.amm"],
      [PROGRAMS.raydiumV4, "raydium"],
      [PROGRAMS.meteoraDlmm, "meteora"],
    ] as const) {
      const event = normalizeRpc(versionedSwap({ side: "sell", programId }), wallet, "sig-sell");
      expect(event?.side).toBe("sell");
      expect(event?.mint).toBe(meme);
      expect(event?.solDelta).toBeCloseTo(0.4);
      expect(event?.venue.venue).toBe(venue);
      expect(event && shouldDiscoverToken(event, new Set([wallet]))).toBe(true);
    }
  });

  it("treats Jupiter WSOL out plus a token in as a buy even when native SOL is only the fee", () => {
    const event = normalizeRpc(
      versionedSwap({ side: "buy", programId: PROGRAMS.jupiterV6, feeOnlySol: true, wsolOut: true }),
      wallet,
      "sig-jup",
    );
    expect(event?.side).toBe("buy");
    expect(event?.mint).toBe(meme);
    expect(event?.venue.venue).toBe("jupiter");
  });

  it("classifies quote flow without caring which venue moved the tokens", () => {
    expect(classifyTrade([{ mint: meme, delta: 10, decimals: 6 }], -0.4).side).toBe("buy");
    expect(classifyTrade([{ mint: meme, delta: -10, decimals: 6 }], 0.4).side).toBe("sell");
  });
});

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const other = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const spam = "SpamMint1111111111111111111111111111111111111";
const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SYSTEM = "11111111111111111111111111111111";
const UNKNOWN_PROGRAM = "Claim1111111111111111111111111111111111111";

type Bal = { mint: string; pre: string; post: string; decimals?: number; index?: number };

/** Wallet is account 0 (fee payer) unless `walletIndex` says another signer paid. */
function rpcTx(input: {
  programs: string[];
  preSol: number;
  postSol: number;
  fee?: number;
  balances: Bal[];
  walletIndex?: number;
}): RpcTransaction {
  const walletIndex = input.walletIndex ?? 0;
  const keys: { pubkey: string }[] = [{ pubkey: other }, { pubkey: other }];
  keys[walletIndex] = { pubkey: wallet };
  const pre = input.balances.filter((b) => b.pre !== "absent");
  const row = (b: Bal, amount: string, i: number) => ({
    owner: wallet,
    mint: b.mint,
    accountIndex: b.index ?? 2 + i,
    uiTokenAmount: { uiAmount: null, amount, decimals: b.decimals ?? 6 },
  });
  return {
    slot: 1,
    blockTime: 1_700_000_000,
    version: 0,
    meta: {
      err: null,
      fee: input.fee ?? 5000,
      preBalances: walletIndex === 0 ? [input.preSol, 0] : [0, input.preSol],
      postBalances: walletIndex === 0 ? [input.postSol, 0] : [0, input.postSol],
      preTokenBalances: pre.map((b) => row(b, b.pre, input.balances.indexOf(b))),
      postTokenBalances: input.balances.map((b, i) => row(b, b.post, i)),
      innerInstructions: [],
    },
    transaction: {
      signatures: ["sig"],
      message: { accountKeys: keys, instructions: input.programs.map((programId) => ({ programId })) },
    },
  };
}

const LAMPORTS = 1_000_000_000;

describe("buy needs a quote leg: transfers are not trades", () => {
  it("POTUS-style airdrop (sol 0, +49,500 tokens, only ATA + Token + System) is transfer_in", () => {
    const event = normalizeRpc(
      rpcTx({
        programs: [ATA, TOKEN, SYSTEM],
        preSol: 5 * LAMPORTS,
        postSol: 5 * LAMPORTS,
        fee: 0,
        walletIndex: 1,
        balances: [{ mint: meme, pre: "0", post: "49500000000", decimals: 6, index: 2 }],
      }),
      wallet,
      "sig-airdrop",
    );
    expect(event?.side).toBe("transfer_in");
    expect(event?.tokenDelta).toBeCloseTo(49500);
    expect(event && shouldDiscoverToken(event, new Set([wallet]))).toBe(false);
  });

  it("a dust airdrop is transfer_in even when it comes through an unfamiliar program", () => {
    const event = normalizeRpc(
      rpcTx({ programs: [UNKNOWN_PROGRAM, TOKEN], preSol: LAMPORTS, postSol: LAMPORTS, walletIndex: 1, balances: [{ mint: spam, pre: "0", post: "1" }] }),
      wallet,
      "sig-dust",
    );
    expect(event?.side).toBe("transfer_in");
  });

  it("opening your own token account to receive tokens: the fee and the rent are not a payment, even next to a known AMM", () => {
    const event = normalizeRpc(
      rpcTx({
        programs: [PROGRAMS.raydiumV4, ATA, TOKEN, SYSTEM],
        preSol: LAMPORTS,
        postSol: LAMPORTS - 5000 - 2_039_280,
        fee: 5000,
        balances: [{ mint: meme, pre: "absent", post: "5000000" }],
      }),
      wallet,
      "sig-claim",
    );
    expect(event?.side).toBe("transfer_in");
    // the same SOL loss with no new token account (nothing explains it but a payment) is a buy
    const paid = normalizeRpc(
      rpcTx({
        programs: [PROGRAMS.raydiumV4, TOKEN],
        preSol: LAMPORTS,
        postSol: LAMPORTS - 5000 - 2_039_280,
        fee: 5000,
        balances: [{ mint: meme, pre: "1", post: "5000000" }],
      }),
      wallet,
      "sig-paid-small",
    );
    expect(paid?.side).toBe("buy");
  });

  it("plain System transfer of SOL plus a token transfer in (OTC send) is still a transfer, not a buy", () => {
    const event = normalizeRpc(
      rpcTx({ programs: [SYSTEM, TOKEN], preSol: 2 * LAMPORTS, postSol: LAMPORTS, balances: [{ mint: meme, pre: "0", post: "1000000" }] }),
      wallet,
      "sig-otc",
    );
    expect(event?.side).toBe("transfer_in");
  });

  it("a pure outgoing token transfer is transfer_out, not a sell", () => {
    const event = normalizeRpc(
      rpcTx({ programs: [TOKEN], preSol: LAMPORTS, postSol: LAMPORTS - 5000, balances: [{ mint: meme, pre: "5000000", post: "0" }] }),
      wallet,
      "sig-send",
    );
    expect(event?.side).toBe("transfer_out");
    expect(event && shouldDiscoverToken(event, new Set([wallet]))).toBe(false);
  });

  it("a bonding-curve buy on pump.fun (SOL out, token in) is a buy", () => {
    const event = normalizeRpc(
      rpcTx({ programs: [PROGRAMS.pumpFun, TOKEN, ATA, SYSTEM], preSol: 2 * LAMPORTS, postSol: 1.5 * LAMPORTS, fee: 10_000, balances: [{ mint: meme, pre: "0", post: "2500000" }] }),
      wallet,
      "sig-pump",
    );
    expect(event?.side).toBe("buy");
    expect(event?.mint).toBe(meme);
  });

  it("a Jupiter route paid from a wrapped-SOL account that is opened and closed in the tx is a buy (native SOL carries the cost)", () => {
    const event = normalizeRpc(
      rpcTx({ programs: [PROGRAMS.jupiterV6, PROGRAMS.raydiumCpmm, TOKEN, ATA, SYSTEM], preSol: 3 * LAMPORTS, postSol: 2 * LAMPORTS - 2_039_280, fee: 5000, balances: [{ mint: meme, pre: "0", post: "9000000" }] }),
      wallet,
      "sig-jup-wrap",
    );
    expect(event?.side).toBe("buy");
  });

  it("a swap paid in USDC with SOL flat and another signer paying the fee is a buy", () => {
    const event = normalizeRpc(
      rpcTx({
        programs: [PROGRAMS.jupiterV6, PROGRAMS.pumpFun, TOKEN],
        preSol: 56 * LAMPORTS,
        postSol: 56 * LAMPORTS,
        walletIndex: 1,
        balances: [
          { mint: USDC, pre: "7509693870", post: "7499692972", index: 2 },
          { mint: meme, pre: "27020057", post: "27669801", index: 3 },
        ],
      }),
      wallet,
      "sig-usdc-buy",
    );
    expect(event?.side).toBe("buy");
    expect(event?.mint).toBe(meme);
  });

  it("USDC paid plus a closed WSOL account refund (native SOL up a little) is still a buy", () => {
    const event = normalizeRpc(
      rpcTx({
        programs: [PROGRAMS.jupiterV6, PROGRAMS.pumpAmm, TOKEN],
        preSol: 56 * LAMPORTS,
        postSol: 56 * LAMPORTS + 1_488_440,
        walletIndex: 1,
        balances: [
          { mint: USDC, pre: "100000000", post: "90000000", index: 2 },
          { mint: meme, pre: "0", post: "1000000", index: 3 },
        ],
      }),
      wallet,
      "sig-usdc-wsol",
    );
    expect(event?.side).toBe("buy");
  });

  it("a sell into SOL and a sell into USDC are both sells", () => {
    const sol = normalizeRpc(
      rpcTx({ programs: [PROGRAMS.pumpAmm, TOKEN], preSol: LAMPORTS, postSol: 1.4 * LAMPORTS, balances: [{ mint: meme, pre: "5000000", post: "0" }] }),
      wallet,
      "sig-sell-sol",
    );
    expect(sol?.side).toBe("sell");
    const usdc = normalizeRpc(
      rpcTx({
        programs: [PROGRAMS.jupiterV6, TOKEN],
        preSol: LAMPORTS,
        postSol: LAMPORTS - 5000,
        balances: [
          { mint: meme, pre: "5000000", post: "0", index: 2 },
          { mint: USDC, pre: "0", post: "12000000", index: 3 },
        ],
      }),
      wallet,
      "sig-sell-usdc",
    );
    expect(usdc?.side).toBe("sell");
    expect(usdc?.mint).toBe(meme);
  });

  it("a token leaving while only a tiny amount of SOL leaves (unfamiliar program, no AMM) is transfer_out", () => {
    const event = normalizeRpc(
      rpcTx({ programs: [UNKNOWN_PROGRAM, TOKEN], preSol: LAMPORTS, postSol: LAMPORTS - 1_600_000, balances: [{ mint: meme, pre: "5000000", post: "0" }] }),
      wallet,
      "sig-lock",
    );
    expect(event?.side).toBe("transfer_out");
  });

  it("an unfamiliar program needs a clearly paid amount: 0.0015 SOL is not a buy, 0.5 SOL is", () => {
    const tiny = normalizeRpc(
      rpcTx({ programs: [UNKNOWN_PROGRAM, TOKEN], preSol: LAMPORTS, postSol: LAMPORTS - 1_500_000, balances: [{ mint: meme, pre: "0", post: "1000000" }] }),
      wallet,
      "sig-tiny",
    );
    expect(tiny?.side).toBe("transfer_in");
    const paid = normalizeRpc(
      rpcTx({ programs: [UNKNOWN_PROGRAM, TOKEN], preSol: LAMPORTS, postSol: LAMPORTS / 2, balances: [{ mint: meme, pre: "0", post: "1000000" }] }),
      wallet,
      "sig-paid",
    );
    expect(paid?.side).toBe("buy");
  });

  it("an airdrop and a real buy in one tx: the swap is the buy (the larger incoming token), not a spam transfer", () => {
    const event = normalizeRpc(
      rpcTx({
        programs: [PROGRAMS.pumpFun, TOKEN, ATA, SYSTEM],
        preSol: 2 * LAMPORTS,
        postSol: LAMPORTS,
        balances: [
          { mint: spam, pre: "0", post: "49500", index: 2 },
          { mint: meme, pre: "0", post: "9000000", index: 3 },
        ],
      }),
      wallet,
      "sig-mixed",
    );
    expect(event?.side).toBe("buy");
    expect(event?.mint).toBe(meme);
  });

  it("token-for-token with no SOL or stable leg is unknown, not a buy", () => {
    const event = normalizeRpc(
      rpcTx({
        programs: [PROGRAMS.jupiterV6, TOKEN],
        preSol: LAMPORTS,
        postSol: LAMPORTS - 5000,
        balances: [
          { mint: meme, pre: "5000000", post: "0", index: 2 },
          { mint: other, pre: "0", post: "700000", index: 3 },
        ],
      }),
      wallet,
      "sig-t2t",
    );
    expect(event?.side).toBe("unknown");
  });

  it("the Helius webhook path applies the same rule: a transfer-only enhanced tx is not a buy", () => {
    const event = normalizeHelius(
      {
        signature: "sig-h-air",
        feePayer: other,
        fee: 5000,
        instructions: [{ programId: ATA }, { programId: TOKEN }],
        accountData: [
          { account: wallet, nativeBalanceChange: 0, tokenBalanceChanges: [{ mint: meme, userAccount: wallet, rawTokenAmount: { tokenAmount: "49500000000", decimals: 6 } }] },
        ],
      },
      new Set([wallet]),
    );
    expect(event?.side).toBe("transfer_in");
    expect(event && shouldDiscoverToken(event, new Set([wallet]))).toBe(false);
  });
});
