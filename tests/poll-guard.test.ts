import { describe, expect, it } from "vitest";
import { PARSE_RPC_CEILING, SIGS_PER_WALLET, parseRpcRoom, planWalletPoll, shouldStartWallet } from "@/lib/logic/poll-guard";

describe("planWalletPoll", () => {
  it("advances a quiet wallet to the newest signature and never leaves a resume cursor", () => {
    expect(planWalletPoll({ previousCursor: "old", newest: "new", fetched: 3, exhausted: true })).toEqual({
      lastSignature: "new",
      resumeBefore: null,
      throttled: false,
    });
  });

  it("fast-forwards a noisy wallet to the tip after sampling the cap, instead of backfilling", () => {
    const planned = planWalletPoll({
      previousCursor: "old",
      newest: "tip",
      fetched: SIGS_PER_WALLET,
      exhausted: false,
    });
    expect(planned).toEqual({ lastSignature: "tip", resumeBefore: null, throttled: true });
  });

  it("keeps the previous cursor when the wallet has no new signatures", () => {
    expect(planWalletPoll({ previousCursor: "parked", newest: null, fetched: 0, exhausted: true })).toEqual({
      lastSignature: "parked",
      resumeBefore: null,
      throttled: false,
    });
  });
});

describe("poll budgets", () => {
  it("stops starting wallets inside the headroom window so a 25-wallet tick cannot 504", () => {
    const start = 1_000_000;
    expect(shouldStartWallet(start, start + 20_000)).toBe(true);
    expect(shouldStartWallet(start + 18_500, start + 20_000)).toBe(false);
  });

  it("caps further parse_rpc enqueue once the global ceiling is hit", () => {
    expect(parseRpcRoom(0)).toBe(PARSE_RPC_CEILING);
    expect(parseRpcRoom(149)).toBe(1);
    expect(parseRpcRoom(150)).toBe(0);
    expect(parseRpcRoom(400)).toBe(0);
  });
});

import { SIGS_PER_WALLET_CURSOR, signaturePageSize } from "@/lib/logic/poll-guard";
describe("signaturePageSize", () => {
  it("uses a small first page and a larger page once a cursor exists", () => {
    expect(signaturePageSize(null)).toBe(SIGS_PER_WALLET);
    expect(signaturePageSize("sig")).toBe(SIGS_PER_WALLET_CURSOR);
    expect(SIGS_PER_WALLET_CURSOR).toBeGreaterThan(SIGS_PER_WALLET);
  });
});
