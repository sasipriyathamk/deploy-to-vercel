import {describe,expect,it} from "vitest";
import {safetyCoverageBatch} from "@/lib/signals/entry-state";

describe("Scores safety coverage batch",()=>{
  const now=1_800_000_000_000,min=60000;
  it("returns nothing for an empty list",()=>{
    expect(safetyCoverageBatch([],now)).toEqual([]);
  });
  it("picks missing reports first, then the oldest, capped at 10",()=>{
    const rows=[
      {mint:"fresh",safetyAt:now-10*min},
      {mint:"old2",safetyAt:now-3*60*min},
      {mint:"old1",safetyAt:now-9*60*min},
      {mint:"missingB",safetyAt:0},
      {mint:"edge",safetyAt:now-50*min},
      {mint:"young",safetyAt:now-49*min},
      {mint:"missingA",safetyAt:0},
      ...Array.from({length:8},(_,i)=>({mint:"bulk"+i,safetyAt:now-(60+i)*min})),
    ];
    const batch=safetyCoverageBatch(rows,now);
    expect(batch).toHaveLength(10);
    expect(batch.slice(0,2)).toEqual(["missingA","missingB"]);
    expect(batch[2]).toBe("old1");
    expect(batch).not.toContain("fresh");
    expect(batch).not.toContain("young");
    expect(safetyCoverageBatch(rows,now,Number.MAX_SAFE_INTEGER)).toContain("edge");
  });
  it("deduplicates mints",()=>{
    expect(safetyCoverageBatch([{mint:"a",safetyAt:0},{mint:"a",safetyAt:0}],now)).toEqual(["a"]);
  });
});
