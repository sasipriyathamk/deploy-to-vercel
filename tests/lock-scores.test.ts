import {describe,it,expect} from "vitest";
import {evaluate} from "../src/app/scores/model.mjs";
import {buildConfidence,type ConfidenceInput} from "../src/lib/logic/confidence";
const at=1800000000000;
const receipt={v:1,mint:"M",baseMint:"M",status:"valid",scope:"token",pool:null,source:"sample",
  capOrigin:"sample.marketCap",clockKind:"provider_received",observedAt:at,receivedAt:at,
  fields:{price:1,mc:30000,liq:8500,volH1:2000,changeH1:-3}};
const row={at,receipt,mint:"M",cap:30000,conf:83,liq:8500,flagged:false,relock:false,
  holdersUnverified:false,safety:90,momentum:30,flow:60,gmgnAt:at-900000};
const check=(diff:Record<string,unknown>={})=>evaluate({...row,...diff},at);
describe("lock scores",()=>{
  it("uses only frozen evidence",()=>{
    expect(check().opportunity).toBeCloseTo(100/(1+Math.exp(1.5608662192224398)),8);
    expect(check().catalyst).toBe(60);
    expect(check({peak:900000,hit:true,currentConfidence:100})).toEqual(check());
    expect(check({flow:0}).catalyst).toBe(40);
    expect(check({flow:0}).opportunity).toBe(check().opportunity);
  });
  it("withholds both scores when the lock fails evidence checks",()=>{
    for(const diff of [{mint:"X"},{at:at+1},{conf:80},{conf:94},{cap:600001},{liq:8499},{liq:null},{liq:8501},
      {flagged:true},{flagged:null},{relock:true},{holdersUnverified:true},{receipt:null},{receipt:{...receipt,capOrigin:"x.fdv"}},
      {receipt:{...receipt,receivedAt:at-300001,observedAt:at-300001}}]){
      expect(check(diff).opportunity).toBeNull();
      expect(check(diff).catalyst).toBeNull();
    }
  });
  it("never imputes absent or out-of-window factors",()=>{
    for(const diff of [{flow:null},{flow:101},{momentum:NaN},{gmgnAt:at+1},{gmgnAt:at-900001}]){
      expect(check(diff).catalyst).toBeNull();
      expect(check(diff).opportunity).toBe(check().opportunity);
    }
  });
  it("does not claim fading volume from a missing window",()=>{
    const result=(volH1:number|null,volM5:number|null)=>buildConfidence({now:new Date(at),volH1,volM5} as ConfidenceInput);
    expect(result(null,0).reasons).not.toContain("Volume faded");
    expect(result(100,null).reasons).not.toContain("Volume faded");
    expect(result(100,null).confidence).toBe(51);
    expect(result(0,0).reasons).toContain("Volume faded");
  });
});
