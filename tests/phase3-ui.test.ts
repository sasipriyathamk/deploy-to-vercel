import {describe,it,expect} from "vitest";
import {pageOf,statusLabel,wilson,summarizeOutcomes} from "@/lib/ui/phase3";
describe("phase3 display only",()=>{
it("bounds page and preserves unknown",()=>{expect(pageOf(0)).toBe(1);expect(pageOf("abc")).toBe(1);expect(pageOf(100001)).toBe(100);expect(wilson(0,0)).toBeNull()});
it("only recorded rejection REJECT; no unvalidated STRONG",()=>{expect(statusLabel("rejected_junk",false).label).toBe("REJECT");expect(statusLabel("watching",true).label).toBe("WATCH");expect(statusLabel("seen",false).label).toBe("WATCH")});
it("uses observed milestones within 72h and rejects absent liquidity",()=>{const base={mint:"a",symbol:"A",locked_at:"2026-12-01T00:00Z",entry_confidence:85,entry_price_usd:1,entry_liq_usd:8500,hit_2x_at:"2026-12-03T00:00Z",last_updated_at:null,audit_flagged:false,audit_flag_codes:null};const result=summarizeOutcomes([base,{...base,entry_liq_usd:null},{...base,hit_2x_at:"2026-12-05T00:00Z"}]);expect(result.observed).toBe(1);expect(result.unknown).toBe(2);expect(result.n).toBe(3);expect(result.ci?.[0]).toBeGreaterThan(0)});
});
