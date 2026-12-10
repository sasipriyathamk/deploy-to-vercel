import { describe, expect, it } from "vitest";
import { applyHistory, applyObservation, type LifeObs, type LifeState } from "@/lib/logic/lifecycle";
import {
  acceptedMcapSeries,
  peakWithoutSpike,
  settleQuote,
  type SettledQuote,
} from "@/lib/logic/quote-tick";

const T0 = Date.parse("2026-12-10T04:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000);

function obs(min: number, mcap: number, extra: Partial<LifeObs> = {}): LifeObs {
  return {
    now: at(min),
    createdAt: new Date(T0 - 2 * 3_600_000),
    firstSeenAt: at(0),
    lockedAt: at(0),
    lockEntryMcap: 521_000,
    lockEntryConf: 85,
    confidence: 85,
    mcapUsd: mcap,
    peakMcapUsd: null,
    peakAt: null,
    volH1: 40_000,
    volH24: 200_000,
    volM5: 4_000,
    buysM5: 20,
    sellsM5: 18,
    buysH1: 200,
    sellsH1: 180,
    sniperBuySol: null,
    sniperStillHolding: null,
    ...extra,
  };
}

function run(mcaps: number[], extra: Partial<LifeObs> = {}): LifeState {
  return applyHistory(mcaps.map((mcap, i) => obs(i * 10, mcap, extra)));
}

const gainKinds = (s: LifeState) => s.milestones.filter((m) => m.kind.startsWith("gain_")).map((m) => m.kind);

/** Walk a price and market cap the way the live writer does, one print at a time. */
function play(prints: { price: number; mcap: number; liq?: number }[]): SettledQuote[] {
  let price: number | null = null;
  let mcap: number | null = null;
  let holdPrice: number | null = null;
  let holdMcap: number | null = null;
  return prints.map((print) => {
    const settled = settleQuote({
      price, mcap, holdPrice, holdMcap,
      nextPrice: print.price, nextMcap: print.mcap, liqUsd: print.liq ?? 40_000,
    });
    price = settled.price;
    mcap = settled.mcap;
    holdPrice = settled.holdPrice;
    holdMcap = settled.holdMcap;
    return settled;
  });
}

describe("settleQuote", () => {
  it("holds a single absurd print and drops it when the next print does not agree", () => {
    const [first, spike, back] = play([
      { price: 0.000521, mcap: 521_000 },
      { price: 1, mcap: 999_991_030 },
      { price: 0.0007, mcap: 700_000 },
    ]);
    expect(first?.acceptedNext).toBe(true);
    expect(spike).toMatchObject({ acceptedNext: false, price: 0.000521, mcap: 521_000, holdPrice: 1, holdMcap: 999_991_030 });
    expect(back).toMatchObject({ acceptedNext: true, price: 0.0007, mcap: 700_000, holdPrice: null, holdMcap: null });
  });

  it("accepts a gradual 30x run on every print", () => {
    const prints = [521_000];
    while (prints[prints.length - 1]! < 521_000 * 30) prints.push(Math.round(prints[prints.length - 1]! * 1.45));
    expect(prints[prints.length - 1]! / prints[0]!).toBeGreaterThanOrEqual(30);
    const settled = play(prints.map((mcap) => ({ price: mcap / 1e9, mcap })));
    expect(settled.every((s) => s.acceptedNext)).toBe(true);
    expect(settled[settled.length - 1]?.mcap).toBe(prints[prints.length - 1]);
    expect(settled.every((s) => s.holdMcap == null)).toBe(true);
  });

  it("accepts a fast jump only after the next print lands in the same band", () => {
    const [base, jump, confirm] = play([
      { price: 0.000521, mcap: 521_000 },
      { price: 0.0156, mcap: 15_630_000 },
      { price: 0.015, mcap: 15_000_000 },
    ]);
    expect(base?.mcap).toBe(521_000);
    expect(jump).toMatchObject({ acceptedNext: false, mcap: 521_000, holdMcap: 15_630_000 });
    expect(confirm).toMatchObject({ acceptedNext: true, mcap: 15_000_000, holdMcap: null });
  });

  it("does not treat a replay of the same snapshot as the confirming reading", () => {
    const held = settleQuote({
      price: 0.0005, mcap: 500_000, holdPrice: null, holdMcap: null, holdAt: null,
      nextPrice: 1, nextMcap: 999_991_030, nextAt: 1_000, liqUsd: 20_000,
    });
    expect(held.acceptedNext).toBe(false);
    const replay = settleQuote({
      price: held.price, mcap: held.mcap, holdPrice: held.holdPrice, holdMcap: held.holdMcap, holdAt: held.holdAt,
      nextPrice: 1, nextMcap: 999_991_030, nextAt: 1_000, liqUsd: 20_000,
    });
    expect(replay.acceptedNext).toBe(false);
    expect(replay.mcap).toBe(500_000);
    const later = settleQuote({
      price: replay.price, mcap: replay.mcap, holdPrice: replay.holdPrice, holdMcap: replay.holdMcap, holdAt: replay.holdAt,
      nextPrice: 1.05, nextMcap: 1_050_000_000, nextAt: 2_000, liqUsd: 20_000,
    });
    expect(later.acceptedNext).toBe(true);
    expect(later.mcap).toBe(1_050_000_000);
  });

  it("holds a market cap that dwarfs its liquidity even when the multiple is under the jump cap", () => {
    const [base, thin, again] = play([
      { price: 0.0001, mcap: 100_000, liq: 20_000 },
      { price: 0.0006, mcap: 600_000, liq: 80 },
      { price: 0.00061, mcap: 610_000, liq: 90 },
    ]);
    expect(base?.acceptedNext).toBe(true);
    expect(thin).toMatchObject({ acceptedNext: false, mcap: 100_000, holdMcap: 600_000 });
    expect(again).toMatchObject({ acceptedNext: true, mcap: 610_000, holdMcap: null });
  });
});

describe("lifecycle ignores an unconfirmed price spike", () => {
  it("a single bad spike does not become the peak, fire 2x/3x/5x, or stick the token in a 99% drawdown", () => {
    const s = run([521_000, 800_000, 1_000_000, 999_991_030, 950_000]);
    expect(s.peakMc).toBe(1_000_000);
    expect(s.postLockPeakMc).toBe(1_000_000);
    expect(s.cursor.swingHigh).toBe(1_000_000);
    expect(gainKinds(s)).toEqual([]);
    expect(s.drawdownFromPeakPct).toBeLessThan(10);
    expect(s.lifecycleStage).not.toBe("cooling");
    expect(s.currentMcap).toBe(950_000);
  });

  it("a stored lock peak of $1B is ignored when the samples around it are near $1M", () => {
    const hist = run([521_000, 800_000, 1_000_000, 950_000]);
    const live = applyObservation(hist, obs(50, 940_000, {
      lockPeakMcap: 999_991_030,
      lockPeakAt: at(30),
    }));
    expect(live.peakMc).toBe(1_000_000);
    expect(gainKinds(live)).toEqual([]);
    expect(live.drawdownFromPeakPct).toBeLessThan(10);
    expect(live.lifecycleStage).not.toBe("cooling");
  });

  it("a gradual 30x run still records the peak and the 2x/3x/5x milestones", () => {
    const mcaps = [521_000];
    while (mcaps[mcaps.length - 1]! < 521_000 * 30) mcaps.push(Math.round(mcaps[mcaps.length - 1]! * 1.45));
    const s = run(mcaps);
    expect(s.peakMc).toBe(mcaps[mcaps.length - 1]);
    expect(gainKinds(s)).toEqual(["gain_2x", "gain_3x", "gain_5x"]);
    expect(s.lifecycleStage).not.toBe("cooling");
  });

  it("a fast jump is ignored until the next reading confirms it, then the milestones fire", () => {
    const pending = run([521_000, 15_630_000]);
    expect(pending.peakMc).toBe(521_000);
    expect(gainKinds(pending)).toEqual([]);
    expect(pending.currentMcap).toBe(521_000);

    const confirmed = run([521_000, 15_630_000, 15_000_000]);
    expect(confirmed.peakMc).toBe(15_630_000);
    expect(confirmed.postLockPeakMc).toBe(15_630_000);
    expect(gainKinds(confirmed)).toEqual(["gain_2x", "gain_3x", "gain_5x"]);
    expect(confirmed.currentMcap).toBe(15_000_000);
    expect(confirmed.drawdownFromPeakPct).toBeLessThan(10);
  });
});

describe("read-time peak correction", () => {
  it("replaces a stored peak that is the unconfirmed sample, and keeps a real 30x and a candle-only high", () => {
    const spike = [521_000, 800_000, 1_000_000, 999_991_030, 950_000];
    expect(peakWithoutSpike(999_991_030, spike)).toBe(1_000_000);
    expect(acceptedMcapSeries(spike)).toEqual([521_000, 800_000, 1_000_000, 1_000_000, 950_000]);

    const run30 = [521_000];
    while (run30[run30.length - 1]! < 521_000 * 30) run30.push(Math.round(run30[run30.length - 1]! * 1.45));
    expect(peakWithoutSpike(run30[run30.length - 1]!, run30)).toBe(run30[run30.length - 1]);

    // Candle high the polls never printed: not echoed, so the stored peak stays.
    expect(peakWithoutSpike(521_000 * 12, [521_000, 600_000, 580_000])).toBe(521_000 * 12);
  });
});
