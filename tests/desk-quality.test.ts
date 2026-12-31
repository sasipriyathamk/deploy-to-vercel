import { it, expect, vi, afterEach } from "vitest";
import { coverage, dnScore } from "../src/lib/desk/quality";
import { backups, jupiter, windowOf } from "../src/app/desk/backups";
import { storedQuoteAge } from "../src/app/desk/useLiveDexPrices";
import { score, blank, type Token } from "../src/lib/desk/model";
import type { ThesisLog } from "../src/lib/fomo/theses";
const t: Token = {
  mint: "A".repeat(36),
  at: 100000000,
  auto: 89,
  lock: 50000,
  review: blank,
  symbol: "A",
  name: "Test",
  image: null,
  lockPrice: null,
  lockScore: 85,
  first: null,
  freezeOff: null,
  top: null,
  bundle: null,
  dev: null,
  lp: null,
  safety: null,
  momentum: null,
  flow: null,
  smart: null,
  tracked: 0,
  sol: null,
  pressure: null,
  quality: null,
  growth: null,
  trail: [],
  x: null,
  site: null,
  telegram: null,
  latest: {
    mc: 40000,
    holders: null,
    price: null,
    source: "stored",
    at: 100000000,
    liq: null,
    buys: null,
    sells: null,
  },
  mintOff: false,
};
it("keeps unknown, clean, risky and unsafe distinct without changing confidence", () => {
  const dn = {
    status: "clean" as const,
    walletSupplyPct: null,
    safeLiquidity: true,
  };
  expect(dnScore(null)).toBeNull();
  expect(dnScore(dn)).toBe(100);
  expect(dnScore({ ...dn, safeLiquidity: false })).toBe(0);
  expect(dnScore({ ...dn, safeLiquidity: null })).toBeNull();
  expect(dnScore({ ...dn, status: "dangerous" })).toBe(0);
  expect(
    [null, 0, 5, 50, 100, 101].map((walletSupplyPct) =>
      dnScore({ ...dn, status: "risky", walletSupplyPct }),
    ),
  ).toEqual([null, 80, 76, 40, 0, null]);
  expect(score({ ...t, dn })).toMatchObject({ auto: 89, deepnets: 100 });
});
it("separates known risks from gaps and old records from current MC", () => {
  const report = coverage({ ...t, priceAt: 1, lockLp: 100, quality: 0 }, t.at);
  expect(report.gaps).toEqual(
    expect.arrayContaining(["Fresh MC", "LP reading", "Deepnets"]),
  );
  expect(report.gaps).not.toContain("Mint authority");
  expect(report.gaps).not.toContain("Buyer quality");
  expect(coverage(t, t.at, { marketCap: 100 }).filled).toBe(report.filled);
});
it("rejects unrelated Jupiter results and preserves a stored authority warning", () => {
  const result = {
    id: t.mint,
    holderCount: 22,
    audit: {
      mintAuthorityDisabled: true,
      freezeAuthorityDisabled: true,
      topHoldersPercentage: 110,
    },
  };
  expect(jupiter(t, [{ ...result, id: "other" }])).toEqual({});
  expect(jupiter(t, [result])).toEqual({
    freezeOff: true,
    latest: { ...t.latest, holders: 22 },
  });
});
it("counts distinct FOMO authors in the pre-lock window only", () => {
  const log = {
    lockAt: t.at,
    fetchedAt: t.at + 1,
    preLock: { fetched: 2, more: false },
    items: [-1, -2, 1, -21600001].map((offset) => ({
      at: t.at + offset,
      handle: "Alice",
    })),
  } as ThesisLog & { lockAt: number };
  expect(windowOf(t, log)).toMatchObject({
    posts: 2,
    authors: 1,
    capped: false,
  });
  expect(windowOf(t, { ...log, lockAt: 1 })?.capped).toBe(true);
});
afterEach(() => vi.unstubAllGlobals());
it("only reads same-origin retained FOMO cache; missing authority/order data remains unknown", async () => {
  vi.stubGlobal("location", { origin: "https://localhost" });
  vi.stubGlobal("document", { hidden: false });
  const request = vi.fn(async (url: string) => {
    expect(url).toBe("/api/token-fomo/"+t.mint);
    throw Error("offline");
  });
  vi.stubGlobal("fetch", request);
  const apply = vi.fn();
  await backups(t, apply);
  await backups(t, apply);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls.every(([url])=>url.startsWith("/api/token-fomo/"))).toBe(true);
  expect(apply).not.toHaveBeenCalled();
});

import { explainRating, warnings } from "../src/lib/desk/ratings";
it("separates confidence, score and review while flagging a breached floor", () => {
  const token = { ...t, lockScore: 90, auto: 85, tokenScore: 62 };
  expect(score(token)).toMatchObject({
    auto: 85,
    tokenScore: 62,
    lockScore: 90,
    delta: -5,
  });
  expect(warnings(token, 39999)).toHaveLength(1);
  expect(warnings(token, 40000)).toEqual([]);
  expect(warnings({ ...token, scorePending: true })).toHaveLength(1);
  const score_breakdown = {
    base: 50,
    liquidity: 12,
    volume: 0,
    buyPressure: 0,
    holders: 0,
    authorities: 0,
    rugcheck: 0,
    age: 0,
    venue: 0,
    drawdown: 0,
    postEntry: 0,
    total: 62,
  };
  const row = {
    score_breakdown,
    confidence: 85,
    confidence_reasons: ["Liquidity holding"],
  };
  expect(explainRating(token, row).factors).toHaveLength(11);
  expect(
    explainRating(token, {
      ...row,
      score_breakdown: { ...score_breakdown, base: 55 },
    }).factors,
  ).toEqual([]);
  expect(explainRating(token, { ...row, confidence: 82 }).reasons).toEqual([]);
});

it("stored display uses record clock, never assigns freshness to missing/future clocks",()=>{
 const now=Date.now();expect(storedQuoteAge(now-2000,now)).toBe("dated");expect(storedQuoteAge(now-1800001,now)).toBe("stale");for(const at of [null,undefined,0,NaN,now+1])expect(storedQuoteAge(at,now)).toBe("unknown");
});
