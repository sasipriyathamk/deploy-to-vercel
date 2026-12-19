import { describe, expect, it } from "vitest";
import { classifyWallet } from "../src/lib/wallets/classification";
import { PATTERNS, matchesPattern, patternStats } from "../src/lib/history/patterns";
import type { HistoryRow } from "../src/lib/history/analytics";
const row = (patch: Partial<HistoryRow> = {}) => ({ eligible:true, entryMc:40000, entryLiquidity:12000, confidence:90, milestoneKnown:true, recordedDouble:true, peakPct:410, reviewTiming:null, reviewStatus:null, ...patch } as HistoryRow);
describe("wallet display tiers", () => {
  const base = { enabled:true,tokens:20,scored:20,hit2x:7,first:5,rugged:4 };
  it("uses inclusive S thresholds and makes disabled override all", () => {
    expect(classifyWallet(base)).toBe("S");
    expect(classifyWallet({...base,enabled:false})).toBe("C");
    expect(classifyWallet({...base,hit2x:6})).toBe("A");
  });
  it("does not treat unscored visible tokens as inactive", () => {
    expect(classifyWallet({...base,scored:0})).toBe("B");
    expect(classifyWallet({...base,tokens:0})).toBe("C");
  });
});
describe("pattern evidence", () => {
  it("has all fifteen stable IDs", () => expect(PATTERNS.map(p=>p.id)).toEqual(Array.from({length:15},(_,i)=>"P"+String(i+1).padStart(2,"0"))));
  it("matches eligible MC and liquidity cohorts, preserving missingness", () => {
    expect(matchesPattern(row(),"P01")).toBe(true);
    expect(matchesPattern(row({eligible:false}),"P01")).toBe(false);
    const p=PATTERNS.find(p=>p.id==="P07")!;
    const m=patternStats([row(),row({entryLiquidity:null}),row({entryLiquidity:0}),row({eligible:false})],p);
    expect(m).toMatchObject({eligible:3,known:2,matched:1,hit2x:1,hit3x:1,hit5x:1});
  });
  it("separates later Deepnets reviews and unconfirmed milestones", () => {
    const p=PATTERNS.find(p=>p.id==="P13")!;
    const m=patternStats([row({reviewTiming:"At/before lock",reviewStatus:"risky",milestoneKnown:false}),row({reviewTiming:"After lock",reviewStatus:"clean"})],p);
    expect(m).toMatchObject({known:1,matched:1,milestoneKnown:0,hit2x:0});
    expect(patternStats([row()],PATTERNS[1]!).status).toBe("Needs evidence");
  });
});
