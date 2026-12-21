import { describe, expect, it } from "vitest";
import { summarize, tokenFromRow } from "@/lib/wallets/review";

const row = (o: Record<string, unknown>) => ({ wallet: "W", mint: "M", symbol: "S", bought_at: new Date(1000), sniper_wallet: "W", first_seen_mcap_usd: 20_000, ...o });

describe("wallet review outcomes", () => {
  it("ref = Intel entry MC for Intel tokens (peak from Intel), else first-seen MC (peak = ATH)", () => {
    const i = tokenFromRow(row({ intel_at: new Date(2000), intel_mcap: 50_000, intel_peak: 150_000, ath_mcap_usd: 900_000, live_mcap: 40_000, live_at: new Date(5000), price_at: new Date(4000), last_mcap_usd: 1 }));
    expect([i.refMcap, i.refKind, i.peakX, i.nowX, i.rug, i.path]).toEqual([50_000, "intel", 3, 0.8, false, "intel"]);
    const k = tokenFromRow(row({ ath_mcap_usd: 40_000, last_mcap_usd: 8_000 }));
    expect([k.refKind, k.peakX, k.nowX, k.rug, k.path, k.first]).toEqual(["first_seen", 2, 0.4, true, "keel", true]);
  });
  it("does not prefer lock maintenance or evaluation timestamps to confirmed quotes",()=>{
    const t=tokenFromRow(row({locked_at:new Date(1000),lock_entry:20000,lock_cur:50000,lock_updated:new Date(9000),last_checked_at:new Date(9000),last_mcap_usd:10000,price_at:new Date(2000),live_mcap:30000,live_at:new Date(3000)}));
    expect(t.nowMcap).toBe(30000);
  });
  it("drained pool is a rug; summary counts 2x/5x/rug and medians", () => {
    const a = tokenFromRow(row({ mint: "A", ath_mcap_usd: 120_000, last_mcap_usd: 30_000, last_liq_usd: 100 }));
    const b = tokenFromRow(row({ mint: "B", ath_mcap_usd: 50_000, last_mcap_usd: 45_000, sniper_wallet: "X" }));
    expect(a.rug).toBe(true);
    const [s] = summarize([{ address: "W", label: "w", enabled: true }], [a, b]);
    expect(s).toMatchObject({ tokens: 2, first: 1, hit2x: 2, hit5x: 1, rugged: 1, medPeakX: 4.25 });
  });
});

import { sortTokens } from "@/lib/wallets/review";
describe("wallet token sort", () => {
  it("sorts by peak desc/asc with missing values last, notes from a map", () => {
    const t = (mint: string, ath: number | null, first: number | null = 20_000) => tokenFromRow(row({ mint, ath_mcap_usd: ath, first_seen_mcap_usd: first, last_mcap_usd: 20_000 }));
    const list = [t("A", 40_000), t("B", 100_000), t("C", null, null), t("D", 60_000)];
    expect(sortTokens(list, "peak", "desc").map((x) => x.mint)).toEqual(["B", "D", "A", "C"]);
    expect(sortTokens(list, "peak", "asc").map((x) => x.mint)).toEqual(["A", "D", "B", "C"]);
    expect(sortTokens(list, "notes", "desc", new Map([["D", 3], ["A", 1]])).map((x) => x.mint)).toEqual(["D", "A", "B", "C"]);
  });
});
