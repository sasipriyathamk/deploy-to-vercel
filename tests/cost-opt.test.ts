import { describe, expect, it } from "vitest";
import { summarizePollFailures } from "@/lib/pipeline";
import { stableBudgetReason } from "@/lib/capture/once";

describe("cost-optimization helpers", () => {
  it("collapses per-wallet poll signature errors into one summary line", () => {
    const sig1 = "5SjRCv9FcqH2HzUGXb8Pp3ukdWWk11irQHVDEMAKerN7QUYtBTC7XTiZnFZRBUGEKvPVMmDCSVdsrkGjSJHHzTy9";
    const sig2 = "WiBnYezsRocdzHrnQJMFe9Adbqksp6mayu77tA4Lpn3K2Ks95jkvhaaBEJ9fJV9xmnq6YTaowueuJ2DtR6BQf9G";
    const summary = summarizePollFailures(
      [
        { address: "WalletA", message: `Transaction ${sig1} not found` },
        { address: "WalletB", message: `Transaction ${sig2} not found` },
        { address: "WalletC", message: "HTTP 503 upstream" },
      ],
      200,
    );
    expect(summary).toContain("3/200 wallets failed");
    expect(summary).toContain('2x "Transaction <sig> not found" (e.g. WalletA, WalletB)');
    expect(summary).toContain('1x "HTTP 503 upstream" (e.g. WalletC)');
  });

  it("strips fluctuating credit counters from capture_once budget reasons", () => {
    expect(
      stableBudgetReason("budget: key-wide Helius guard (~131101/32000 credits per 24h)"),
    ).toBe("budget: key-wide Helius guard");
    expect(
      stableBudgetReason("budget: daily Helius trace cap (120/120 tokens)"),
    ).toBe("budget: daily Helius trace cap");
    expect(
      stableBudgetReason("budget: Helius paused after 429"),
    ).toBe("budget: Helius paused after 429");
    expect(stableBudgetReason(null)).toBe("budget: Helius guard active");
  });
});
