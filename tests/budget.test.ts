import { describe, expect, it } from "vitest";
import { exceedsProviderBudget } from "@/lib/budgets";
import { queueBudgetMs } from "@/lib/pipeline";

describe("provider budget comparisons", () => {
  it("does not treat a string count of 3 as over a 120 budget", () => {
    expect("3" >= "120").toBe(true);
    expect(exceedsProviderBudget("3", 120)).toBe(false);
    expect(exceedsProviderBudget("3", "120")).toBe(false);
    expect(exceedsProviderBudget(3, 120)).toBe(false);
    expect(exceedsProviderBudget("119", 120)).toBe(false);
    expect(exceedsProviderBudget("120", 120)).toBe(true);
    expect(exceedsProviderBudget("121", "120")).toBe(true);
    expect(exceedsProviderBudget("not-a-number", 120)).toBe(false);
  });
});

describe("queue time budget", () => {
  it("gives a poll the rest of an 80s queue budget instead of a 12s nibble", () => {
    expect(queueBudgetMs(0)).toBe(80_000);
    expect(queueBudgetMs(2_000)).toBe(78_000);
    expect(queueBudgetMs(12_000)).toBe(68_000);
    expect(queueBudgetMs(80_000)).toBe(0);
    expect(queueBudgetMs(90_000)).toBe(0);
  });
});
