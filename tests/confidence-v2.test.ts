import {describe,it,expect} from "vitest";
import {candidateSql} from "../src/lib/confidence-v2/store";
import {scoreV2,type Evidence} from "../src/lib/confidence-v2/model";
const base:Evidence={mc:93000,liq:26000,rankMc:93000,rankLiq:26000,ageHours:11,v1:90,pending:false,risk:1,top:21,insiders:0,revoked:true,safetyFresh:true,holders:1200,priorHolders:1100,peakHolders:1270,priorMc:82000,priorLiq:24000,peakMc:180000,peakLiq:38000,buyShare:.63,buys:278,sells:161,vol5:19045,vol60:163707,graduated:true,migrationObserved:true,walletCount:2,theses:8,bundler:.2,dev:0,rankFresh:true,matchingHistory:true,quoteRankGapMs:0};
describe("confidence V2 shadow",()=>{
 it("recognizes recovery and migration, without rewarding V1 or unverified narrative",()=>{
 const r=scoreV2(base);expect(r.score).toBeGreaterThanOrEqual(65);expect(r.qualified).toBe(true);expect(r.drawdown).toBeCloseTo(.483,2);expect(r.retention).toBeCloseTo(.945,2);
 expect(scoreV2({...base,v1:50,theses:1000}).score).toBe(r.score);
 });
 it("withholds stale, pending, missing and unsafe evidence",()=>{
 for(const p of [{safetyFresh:false},{pending:true},{insiders:null},{revoked:false},{risk:70},{top:50},{insiders:30},{liq:8400},{mc:15000001},{bundler:.5},{rankMc:40000},{quoteRankGapMs:360001}])expect(scoreV2({...base,...p}).qualified).toBe(false);
 });
 it("does not fabricate missing holder history",()=>{const r=scoreV2({...base,holders:null,priorHolders:null,peakHolders:null,rankMc:null,rankLiq:null,rankFresh:false,matchingHistory:false});expect(r.retention).toBeNull();expect(r.drawdown).toBeNull();expect(r.parts.holders).toBe(0);expect(r.parts.timing).toBe(0)});
 it("does not reward extreme expansion as timing",()=>{expect(scoreV2({...base,rankMc:200000}).parts.timing).toBe(0)});
 it("uses only non-quarantined positive rank measurements for every historical input",()=>{const arms=candidateSql.split("token_score_history s").slice(1);expect(arms).toHaveLength(4);for(const arm of arms){expect(arm).toMatch(/s.source='rank' AND s.mcap_usd>0 AND NOT EXISTS\(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=s.mint AND q.observed_at=s.observed_at\)/)}});
 it("bounds all scores",()=>{expect(scoreV2({...base,walletCount:1000,ageHours:10000}).score).toBeLessThanOrEqual(100)});
});
