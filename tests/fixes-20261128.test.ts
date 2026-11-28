import { describe, expect, it } from "vitest";
import { lpLockedFrom, top10ExclLp } from "@/lib/market";
import { issueSession, verifySession, appSessionAuthorized } from "@/lib/session";

describe("lpLockedFrom", () => {
  it("treats RugCheck lpLockedPct as a percent (no ×100)", () => {
    expect(lpLockedFrom({ lpLockedPct: 0.5 })).toBe(0.5);
    expect(lpLockedFrom({ lpLockedPct: 87 })).toBe(87);
  });
  it("reads markets[].lp even when an object tokenMeta is present", () => {
    expect(lpLockedFrom({ tokenMeta: { name: "X" }, markets: [{ lp: { lpLockedPct: 0 } }, { lp: { lpLockedPct: 99.2 } }] })).toBe(99.2);
    expect(lpLockedFrom({ tokenMeta: { name: "X" }, markets: [{ lp: { lpLockedPct: 0.8 } }] })).toBe(0.8);
  });
});

describe("top10ExclLp", () => {
  it("excludes Pump fee program vaults and knownAccounts pools", () => {
    const body = {
      markets: [],
      knownAccounts: { PoolAcct111111111111111111111111111111111: { type: "AMM" } },
      topHolders: [
        { address: "VaultA11111111111111111111111111111111111", owner: "5YxQFdt3Tr9zJLvkFccqXVUwhdTWJQc1fFg2YPbxvxeD", pct: 47.4 },
        { address: "VaultB11111111111111111111111111111111111", owner: "2aSWZ3QXsNLVVBr1UB1HxSw7sqMRR2pv2qa5ohsTi5Gp", pct: 47.4 },
        { address: "PoolAcct111111111111111111111111111111111", owner: "x", pct: 20 },
        { address: "Wallet1111111111111111111111111111111111", owner: "Wallet1111111111111111111111111111111111", pct: 4.97 },
      ],
    };
    expect(top10ExclLp(body)).toBe(4.97);
  });
});

describe("app session", () => {
  it("accepts a fresh signed cookie from the same origin and rejects others", async () => {
    process.env.KEEL_SESSION_SECRET = "test-secret";
    const v = await issueSession();
    expect(await verifySession(v)).toBe(true);
    expect(await verifySession(`${v}x`)).toBe(false);
    expect(await verifySession(await issueSession(Date.now() - 8 * 86400_000))).toBe(false);
    const ok = new Request("https://k.app/api/capture/raw?x=1", { headers: { cookie: `keel_s=${v}`, "sec-fetch-site": "same-origin" } });
    expect(await appSessionAuthorized(ok)).toBe(true);
    const cross = new Request("https://k.app/api/capture/raw", { headers: { cookie: `keel_s=${v}`, "sec-fetch-site": "cross-site" } });
    expect(await appSessionAuthorized(cross)).toBe(false);
    expect(await appSessionAuthorized(new Request("https://k.app/api/capture/raw"))).toBe(false);
    delete process.env.KEEL_SESSION_SECRET;
  });
});
