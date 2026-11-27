import { describe, expect, it } from "vitest";
import { conf80LockVeto } from "@/lib/logic/lock-vetoes";

const now = new Date("2026-11-27T06:00:00Z");
const fresh = new Date("2026-11-27T05:20:00Z"); // 40m old
const aged = new Date("2026-11-26T06:00:00Z"); // 24h old

describe("conf80LockVeto", () => {
  it("kills a fresh launch blow-off (FLOW / steppa)", () => {
    expect(conf80LockVeto({ now, pairCreatedAt: fresh, priceChangeH1: 2180, volH1: 200_000, mcapUsd: 44_000 })).toBe("launch_blowoff");
    expect(conf80LockVeto({ now, firstSeenAt: fresh, priceChangeH1: 10, volH1: 160_000, mcapUsd: 40_000 })).toBe("launch_blowoff");
  });

  it("allows a calm second-wave winner (PERRO / Grinch)", () => {
    expect(conf80LockVeto({ now, pairCreatedAt: aged, firstSeenAt: aged, priceChangeH1: 23, volH1: 3_000, mcapUsd: 19_000, rugcheckNormalised: 1, graphInsiders: 47, top10Pct: 21 })).toBeNull();
  });

  it("kills a late red top (PAIR / PCWINDOW)", () => {
    expect(conf80LockVeto({ now, pairCreatedAt: aged, priceChangeH1: -47.5, volH1: 150_000, mcapUsd: 90_000 })).toBe("late_red_top");
  });

  it("kills a severe insider / top-10 trap (SCAT)", () => {
    expect(conf80LockVeto({ now, pairCreatedAt: aged, priceChangeH1: 88, volH1: 14_000, mcapUsd: 27_000, graphInsiders: 126, top10Pct: 60.8 })).toBe("insider_concentration");
    expect(conf80LockVeto({ now, pairCreatedAt: aged, priceChangeH1: 10, top10Pct: 50 })).toBe("insider_concentration");
    expect(conf80LockVeto({ now, pairCreatedAt: aged, priceChangeH1: 10, rugcheckNormalised: 70 })).toBe("insider_concentration");
  });

  it("does not veto when the supporting fields are missing", () => {
    expect(conf80LockVeto({ now, firstSeenAt: fresh })).toBeNull();
    expect(conf80LockVeto({ now, pairCreatedAt: fresh, priceChangeH1: 80, volH1: 1_000, mcapUsd: 20_000 })).toBeNull();
  });

  it("does not treat a good RugCheck 5/100 as a veto", () => {
    expect(conf80LockVeto({ now, pairCreatedAt: aged, priceChangeH1: 11, rugcheckNormalised: 5, graphInsiders: 8, top10Pct: 22 })).toBeNull();
  });
});
