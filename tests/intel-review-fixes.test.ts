import { describe, expect, it } from "vitest";
import { snapshotFromPairs } from "@/lib/market";
import { qualityOf, staleWhy } from "@/lib/intel/load";
import { drawdownPct } from "@/lib/intel/stats";
import { sincePeakMs, sortCards } from "@/components/intel/intel-table";
import type { IntelCard, IntelSnapshot } from "@/lib/intel/types";

const card = (o: Partial<IntelCard>): IntelCard => ({
  m: "M", s: "S", n: null, img: null, at: 0, n0: 2, n1: 2, e: 10_000, c: 10_000, pk: null, pt: null, lq: 5_000, cf: 80, ob: null, d: false, ap: false, lk: false, lc: null, ta: null, so: "multi", lo: false, ...o,
});

describe("pair MC fallback", () => {
  const mint = "R".repeat(40) + "pump";
  const base = { baseToken: { address: mint, symbol: "R", name: "R" }, quoteToken: { address: "So11111111111111111111111111111111111111112" } };
  it("uses price x 1B for a pump mint when no pair reports an MC, and another pair's MC when one does", () => {
    const noMc = snapshotFromPairs(mint, [{ ...base, dexId: "pumpswap", priceUsd: "0.000003", liquidity: { usd: 2000 } } as never]);
    expect(noMc.mcapUsd).toBeCloseTo(3000);
    const other = snapshotFromPairs(mint, [
      { ...base, dexId: "pumpswap", pairAddress: "a", priceUsd: "0.000003", liquidity: { usd: 2000 } },
      { ...base, dexId: "meteora", pairAddress: "b", priceUsd: "0.0000035", marketCap: 3512, liquidity: { usd: 1 } },
    ] as never);
    expect(other.mcapUsd).toBe(3512);
    const notPump = snapshotFromPairs("X".repeat(44), [{ baseToken: { address: "X".repeat(44) }, quoteToken: { address: "So1" }, priceUsd: "1", liquidity: { usd: 5 } } as never]);
    expect(notPump.mcapUsd).toBeNull();
  });
});

describe("pending stale label", () => {
  it("replaces 'no fresh MC' with the last known MC and its age; leaves other reasons alone", () => {
    const now = Date.parse("2026-11-29T07:00:00Z");
    expect(staleWhy(["conf 62 < 77", "no fresh MC"], 5559, now - 8 * 60_000, now)).toBe("conf 62 < 77 · MC $5.56K stale 8m");
    expect(staleWhy(["no fresh MC"], null, now, now)).toBe("no fresh MC");
    expect(staleWhy([], 5000, now, now)).toBe("checking");
  });
});

describe("drawdown and time since peak", () => {
  it("drawdown is from the peak, never positive, dead is -100, no entry means none", () => {
    expect(drawdownPct(10_000, 40_000, 20_000)).toBeCloseTo(-50);
    expect(drawdownPct(10_000, null, 12_000)).toBeCloseTo(0);
    expect(drawdownPct(10_000, 40_000, 5_000, true)).toBe(-100);
    expect(drawdownPct(null, 40_000, 20_000)).toBeNull();
  });
  it("time since peak only when the peak is above entry; sorts with nulls last", () => {
    const now = 1_000_000;
    const a = card({ m: "a", e: 10_000, pk: 30_000, pt: now - 60_000 });
    const b = card({ m: "b", e: 10_000, pk: 30_000, pt: now - 600_000 });
    const c = card({ m: "c", e: 10_000, pk: 9_000, pt: now - 1_000 });
    expect(sincePeakMs(a, now)).toBe(60_000);
    expect(sincePeakMs(c, now)).toBeNull();
    expect(sortCards([a, b, c], "sp", "asc", now).map((x) => x.m).join("")).toBe("abc");
    expect(sortCards([a, b, c], "sp", "desc", now).map((x) => x.m).join("")).toBe("bac");
    const dd = (m: string, cur: number) => card({ m, e: 10_000, pk: 40_000, c: cur });
    expect(sortCards([dd("x", 30_000), dd("y", 10_000)], "dd", "asc", 0).map((x) => x.m).join("")).toBe("yx");
  });
});

describe("quality fields", () => {
  it("reads stored GMGN fields and growth vs the frozen entry; null when never fetched", () => {
    const entry = { holders: 100, liq: 10_000 } as IntelSnapshot;
    const q = qualityOf({ at: 5, holderCount: 150, liqUsd: 8_000, bundlerRate: 0.12, botDegenRate: 0.3, smartDegen: 2, mintRenounced: true, creatorCreated: 4 }, entry)!;
    expect(q.holdersChgPct).toBeCloseTo(50);
    expect(q.liqChgPct).toBeCloseTo(-20);
    expect(q.bundler).toBe(0.12);
    expect(q.botDegen).toBe(0.3);
    expect(q.mintRenounced).toBe(true);
    expect(q.freezeRenounced).toBeNull();
    expect(qualityOf(null, entry)).toBeNull();
  });
});
