import {describe,it,expect} from "vitest";
import {suspiciousQuote} from "@/lib/logic/quote-integrity";
const now=Date.parse("2026-12-19T15:48:00Z");
const base={price:0.00001385,mc:13830,at:now-60000};
describe("quote integrity",()=>{
 it("rejects LADA-like 8,000x jump",()=>expect(suspiciousQuote({priceUsd:.1208,mcapUsd:120654349},base,now)).toBe("extreme_unconfirmed_move"));
 it("does not cap legitimate normal moves",()=>expect(suspiciousQuote({priceUsd:.0000277,mcapUsd:27660},base,now)).toBeNull());
 it("flags a sudden 15x move for confirmation",()=>expect(suspiciousQuote({priceUsd:.00020775,mcapUsd:207450},base,now)).toBe("extreme_unconfirmed_move"));
 it("flags inconsistent implied supply",()=>expect(suspiciousQuote({priceUsd:.00001385,mcapUsd:1383000},base,now)).toBe("price_market_cap_mismatch"));
 it("does not flag gradual 30x moves by absolute multiple",()=>expect(suspiciousQuote({priceUsd:.0004155,mcapUsd:414900},{...base,at:now-86400000},now)).toBeNull());
});
