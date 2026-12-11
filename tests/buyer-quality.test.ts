import { describe, expect, it } from "vitest";
import { buyerQuality, type RankReading } from "../src/lib/buyer-quality/score";
import { replayOutcome } from "../src/lib/buyer-quality/outcomes";

const minute = 60_000;
const rank: RankReading = {
  at: 30 * minute, holders: 671, smart: 52, buy: 1483 / 2466,
  swaps: 2466, bots: .4662, bundlers: .0811, top10: .2283,
};
const baseline = { ...rank, at: 0, holders: 327, smart: 40 };

describe("Buyer Quality", () => {
  it("reproduces the NOVA example", () => {
    expect(buyerQuality([rank, baseline], rank.at)).toMatchObject({
      score: 46, participation: 30, distribution: 16, warnings: ["High bot share"],
    });
  });

  it("leaves missing factors blank and excludes later readings", () => {
    const missing = { ...rank, bots: null };
    expect(buyerQuality([baseline, missing, { ...rank, at: rank.at + 1 }], rank.at))
      .toMatchObject({ score: null, coverage: 5 });
    expect(buyerQuality([baseline, rank], rank.at - 1)?.at).toBe(0);
  });
});

describe("observed outcomes", () => {
  const entry = { at: 0, marketCap: 100, pool: "same" };
  const quote = (minutes: number, marketCap: number, available = minutes) => ({
    observedAt: minutes * minute, availableAt: available * minute, marketCap, pool: "same",
  });

  it("requires distinct available observations and preserves a confirmed hit", () => {
    const quotes = [quote(2, 200), quote(4, 200), quote(6, 201, 8), quote(9, 9)];
    expect(replayOutcome(quotes, entry, 7 * minute).status).toBe("pending");
    expect(replayOutcome(quotes, entry, 10 * minute)).toMatchObject({ status: "win", targetAt: 6 * minute });
  });

  it("preserves an earlier stop and rejects contradictory quote timestamps", () => {
    expect(replayOutcome([quote(1, 10), quote(2, 200), quote(4, 210)], entry, 5 * minute).status).toBe("stop");
    expect(replayOutcome([quote(1, 8), quote(1, 200)], entry, 5 * minute).status).toBe("ambiguous");
  });
});
