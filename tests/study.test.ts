import { expect,it } from "vitest";
import { previewStudy } from "../src/lib/buyer-quality/study";
const cohort={start:0,source:"live",revision:"v1"};
const lock={mint:"Aa",id:"1",source:"live",at:1800000,confidence:90,marketCap:50000,relock:false,live:true};
const rank={...lock,receivedAt:lock.at,holders:100,smart:10,buy:.6,swaps:60,bots:.1,bundlers:.1,top10:.1,momentum:95};
it("freezes the evidence and decisions available at lock",()=>{
  const prior={...rank,at:0,receivedAt:0,id:"prior",holders:50};
  const current={...rank};
  const result=previewStudy(cohort,[lock],[prior,current,{...rank,momentum:0,receivedAt:lock.at+1}]).locks[0];
  current.momentum=0;
  expect(result.evidence[0].momentum).toBe(95);
  expect(result.decisions).toMatchObject({A:true,B:true,C:true,D:true});
  expect(Object.isFrozen(result.decisions)).toBe(true);
  expect(previewStudy(cohort,[lock],[{...rank,receivedAt:lock.at+1}]).locks[0].decisions.B).toBeNull();
  expect(previewStudy(cohort,[lock],[rank,{...rank,id:"x",momentum:5}]).locks[0].reason).toBe("conflict");
});
it("takes the first 200 distinct eligible live mints even without evidence",()=>{
  const locks=Array.from({length:205},(_,i)=>({...lock,id:String(i+10),mint:String(i),at:lock.at+i+1}));
  const study=previewStudy(cohort,[...locks.reverse(),{...lock,id:"0",marketCap:4999},
    {...lock,mint:"archive",live:false},{...lock,mint:"relock",relock:true},
    {...lock,marketCap:5000},lock,{...lock,id:"2",mint:"aa",marketCap:600000}],[]);
  expect(study.excluded).toEqual(["0"]);
  expect(study.locks).toHaveLength(200);
  expect(study.locks.slice(0,3).map(x=>x.lock.mint)).toEqual(["Aa","aa","0"]);
  expect(study.locks[199].lock.mint).toBe("197");
  expect(study.locks[0].decisions).toEqual({A:true,B:null,C:null,D:null,E:null});
});

it("holds out late receipts and never counts a pre-lock reading as new evidence", async () => {
  const { followQuality } = await import("../src/lib/buyer-quality/study");
  const prior = {...rank, at:0, receivedAt:0, id:"prior"};
  const late = {...rank, at:lock.at+5*60000, receivedAt:lock.at+5*60000+1,id:"late"};
  const result = followQuality(lock,[prior,rank,late],lock.at+15*60000);
  expect(result[0].status).toBe("No new rank");
  expect(result[1].score).toEqual(expect.any(Number));
  expect(result[2].status).toBe("Pending");
  expect(followQuality(lock,[rank,{...late,at:lock.at+15*60000,receivedAt:lock.at+15*60000}],lock.at+15*60000)[1].status).toBe("No baseline");
});
