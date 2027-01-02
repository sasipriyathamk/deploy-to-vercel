import { describe, expect, it } from "vitest";
import { PARSE_RPC_CEILING, SIGS_PER_WALLET, WALLET_POLL_CONCURRENCY, WALLET_POLL_LIMIT, parseRpcRoom, planWalletPoll, poolMap, shouldStartWallet } from "@/lib/logic/poll-guard";

describe("planWalletPoll", () => {
  it("advances a quiet wallet to the newest signature and never leaves a resume cursor", () => {
    expect(planWalletPoll({ previousCursor: "old", newest: "new", fetched: 3, exhausted: true })).toEqual({
      lastSignature: "new",
      resumeBefore: null,
      resumeHead: null,
      throttled: false,
    });
  });

  it("pins a full page and does not skip older unread signatures", () => {
    const planned = planWalletPoll({
      previousCursor: "old",
      newest: "tip",
      oldest: "page-end",
      fetched: SIGS_PER_WALLET,
      exhausted: false,
    });
    expect(planned).toEqual({ lastSignature: "old", resumeBefore: "page-end", resumeHead: "tip", throttled: true });
  });

  it("advances to the pinned head only after the final page",()=>{
    expect(planWalletPoll({previousCursor:"old",pendingHead:"tip",newest:"older",oldest:"oldest",fetched:2,exhausted:true})).toEqual({lastSignature:"tip",resumeBefore:null,resumeHead:null,throttled:false});
    expect(planWalletPoll({previousCursor:"old",pendingHead:"tip",newest:null,fetched:0,exhausted:true})).toEqual({lastSignature:"tip",resumeBefore:null,resumeHead:null,throttled:false});
  });
  it("keeps the previous cursor when the wallet has no new signatures", () => {
    expect(planWalletPoll({ previousCursor: "parked", newest: null, fetched: 0, exhausted: true })).toEqual({
      lastSignature: "parked",
      resumeBefore: null,
      resumeHead: null,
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
    expect(parseRpcRoom(PARSE_RPC_CEILING - 1)).toBe(1);
    expect(parseRpcRoom(PARSE_RPC_CEILING)).toBe(0);
    expect(parseRpcRoom(PARSE_RPC_CEILING + 250)).toBe(0);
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

describe("wallet poll scale", () => {
  it("allows at least 100 wallets per tick with a bounded concurrency pool", () => {
    expect(WALLET_POLL_LIMIT).toBeGreaterThanOrEqual(100);
    expect(WALLET_POLL_CONCURRENCY).toBeGreaterThanOrEqual(5);
    expect(WALLET_POLL_CONCURRENCY).toBeLessThanOrEqual(10);
  });

  it("runs work with a concurrency cap and preserves order", async () => {
    const seen: number[] = [];
    let inflight = 0;
    let max = 0;
    const out = await poolMap([1, 2, 3, 4, 5, 6], 2, async (n) => {
      inflight += 1;
      max = Math.max(max, inflight);
      seen.push(n);
      await new Promise((r) => setTimeout(r, 10));
      inflight -= 1;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50, 60]);
    expect(max).toBeLessThanOrEqual(2);
    expect(seen).toHaveLength(6);
  });
});
