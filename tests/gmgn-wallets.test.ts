import { describe, expect, it } from "vitest";
import { parseWalletList } from "@/lib/gmgn/wallets";

const addr = "STorreSu8X6yPLmiEScNHSGDinqV7j84hWjmvH9SPwk";
const other = "EMr7JziVwVm6LjjeZDcRzEcGQf4cAhH74okb7985m1RV";

describe("GMGN holder list parse", () => {
  it("reads addresses and names from a list payload and skips junk", () => {
    const wallets = parseWalletList({
      list: [
        { address: addr, name: "STorre" },
        { address: addr, name: "dup" },
        { address: "not-an-address", name: "bad" },
        { address: other },
        { account_address: other },
      ],
    });
    expect(wallets).toEqual([
      { address: addr, name: "STorre", winRate: null },
      { address: other, name: null, winRate: null },
    ]);
    expect(parseWalletList([ { address: addr } ])).toEqual([{ address: addr, name: null, winRate: null }]);
    expect(parseWalletList({})).toEqual([]);
  });
});
