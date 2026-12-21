import { describe, expect, it } from "vitest";
import { freshestMcap, itemFromRow, outcomeOf, reviewStats, type ReviewRow } from "@/lib/ui/data";

describe("ui data", () => {
  it("now MC is the freshest positive source", () => {
    expect(freshestMcap([{ mc: 10, at: 1 }, { mc: 20, at: 3 }, { mc: 30, at: 2 }]).mc).toBe(20);
    expect(freshestMcap([{ mc: null, at: 9 }, { mc: 0, at: 8 }, { mc: 5, at: 1 }]).mc).toBe(5);
  });
  it("ignores lock sync and evaluation time when selecting the newest market cap", () => {
    const row = {mint:"M",tok_mcap:10000,tok_at:"2026-12-05T09:00:00Z",last_checked_at:"2026-12-05T12:00:00Z",lock_cur:30000,lock_at_upd:"2026-12-05T12:00:00Z",live_mcap:20000,live_at:"2026-12-05T10:00:00Z"};
    expect(itemFromRow(row)).toMatchObject({mcap:20000,priceAt:Date.parse(row.live_at)});
    expect(itemFromRow({mint:"M",lock_cur:30000,lock_at_upd:row.lock_at_upd})).toMatchObject({mcap:30000,priceAt:null});
  });
  it("gain basis: lock, then Intel, then first seen; sticky 2x floors peak", () => {
    const base = { mint: "M", symbol: "S", tok_mcap: 30_000, tok_at: "2026-12-05T10:00:00Z", first_seen_mcap_usd: 5_000 };
    const locked = itemFromRow({ ...base, locked_at: "2026-12-05T09:00:00Z", entry_confidence: 85, lock_entry: 20_000, lock_peak: 35_000, lock_hit2x: null });
    expect(locked.basis).toBe("lock");
    expect(locked.nowX).toBeCloseTo(1.5);
    expect(locked.peakX).toBeCloseTo(1.75);
    const sticky = itemFromRow({ ...base, locked_at: "2026-12-05T09:00:00Z", entry_confidence: 85, lock_entry: 20_000, lock_peak: 30_000, lock_hit2x: "2026-12-05T09:30:00Z" });
    expect(sticky.peakX).toBe(2);
    const intel = itemFromRow({ ...base, intel_at: "2026-12-05T09:00:00Z", intel_entry: 15_000, intel_peak: 45_000 });
    expect(intel.basis).toBe("intel");
    expect(intel.nowX).toBeCloseTo(2);
    expect(intel.peakX).toBeCloseTo(3);
    const seen = itemFromRow({ ...base, ath_mcap_usd: 40_000 });
    expect(seen.basis).toBe("seen");
    expect(seen.nowX).toBeCloseTo(6);
  });
  it("outcome: sticky 2x win, -85% or dead loss, else open", () => {
    expect(outcomeOf(20_000, 1_000, 2.1, false)).toBe("win");
    expect(outcomeOf(20_000, 1_000, 1.2, true)).toBe("win");
    expect(outcomeOf(20_000, 3_000, 1.2, false)).toBe("loss");
    expect(outcomeOf(100_000, 4_900, 1.2, false)).toBe("loss");
    expect(outcomeOf(20_000, 15_000, 1.2, false)).toBe("open");
  });
  it("stats exclude log-only entries", () => {
    const r = (o: ReviewRow["outcome"], logOnly = false) => ({ outcome: o, logOnly, relock: false, lock: { entry: 20000 }, peakX: 1, nowX: 1 }) as ReviewRow;
    const s = reviewStats([r("win"), r("loss"), r("open"), r("win", true)]);
    expect(s.locks).toBe(3);
    expect(s.winRate).toBeCloseTo(0.5);
  });
});
