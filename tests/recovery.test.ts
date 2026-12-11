import { expect,it } from "vitest";
import { recovery } from "../src/lib/buyer-quality/recovery";
const entry = { mint:"A",pool:"p",marketCap:100,at:0 };
const ticks = (...caps:number[]) => caps.map((marketCap,i)=>({
  ...entry,marketCap,id:String(i),observedAt:(i+1)*60000,availableAt:(i+1)*60000,
  unit:"USD",stale:false,
}));
it("freezes the first supported rebound and records a later reclaim",()=>{
  const rows = ticks(30,25,19,20,30,31,5,6,101,102);
  expect(recovery(entry,rows,300000).bounce).toBeNull();
  expect(recovery(entry,rows,600000)).toMatchObject({
    crashAt:120000,floor:20,bounce:{at:360000,basis:31,evidence:["4","5"]},reclaimAt:600000,
  });
});
it("requires two subsequent valid readings, ignoring duplicates and wrong pools",()=>{
  const rows = ticks(30,29,46,47);
  const last = rows.pop()!;
  for(const invalid of [{id:"2"},{pool:"q"},{stale:true},{mint:"a"},{unit:"SOL"}]){
    expect(recovery(entry,[...rows,{...last,...invalid}],300000).bounce).toBeNull();
  }
  expect(recovery(entry,ticks(30,29,15,14,10,9),400000).bands).toEqual({50:120000,70:120000,90:360000});
});
it("handles conflicting simultaneous evidence",()=>{
  const rows=ticks(30,29,46,47);
  expect(recovery(entry,[...rows,{...rows[3],id:"x",marketCap:9}],300000))
    .toMatchObject({ambiguous:true,bounce:null});
});
