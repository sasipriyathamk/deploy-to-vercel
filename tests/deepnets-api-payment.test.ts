import { describe, expect, it } from "vitest";
import { deepnetsUrl, isAllowedQuote, DEEPNETS_TREASURY, SOLANA_MAINNET, USDC_MINT } from "@/lib/deepnets-api/payment";
import { isDeepnetsEndpoint } from "@/lib/deepnets-api/types";
const quote = { scheme: "exact", network: SOLANA_MAINNET, asset: USDC_MINT, payTo: DEEPNETS_TREASURY, amount: "10000" };
describe("Deepnets x402 guard", () => {
  it("accepts only the published exact mainnet USDC price and treasury", () => {
    expect(isAllowedQuote(quote)).toBe(true);
    for (const change of [{ amount: "10001" }, { amount: 10000 }, { payTo: "other" }, { network: "solana:devnet" }, { asset: "other" }, { scheme: "upto" }]) {
      expect(isAllowedQuote({ ...quote, ...change })).toBe(false);
    }
  });
  it("restricts URLs to the four allowlisted mint endpoints", () => {
    expect(deepnetsUrl("8J1rJYZN5S3zhFqm19mMY3pB7gW3CjJ3CM6VxczGpump","token-safety")).toContain("https://api.deepnets.ai/api/token-safety?mint=");
    expect(isDeepnetsEndpoint("holder-analysis")).toBe(false);
    expect(isDeepnetsEndpoint("constructor")).toBe(false);
    expect(() => deepnetsUrl("https://bad.example", "token-safety")).toThrow();
  });
});
