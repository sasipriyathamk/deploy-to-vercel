import {expect,it} from "vitest";
import {computeTokenForecastV3} from "../src/lib/forecast/compute-v3";
function forecast(values:number[]){
 return computeTokenForecastV3({
 mint:"test",priceUsd:1,mcapUsd:40000,liqUsd:null,lockAt:1,observedAt:3,obsCount:3,
 pairCreatedAt:1,confidence:85,momentum:80,safety:83,flow:35,holderCount:null,
 bundlerRate:null,insiderRate:null,top10Rate:null,devHoldRate:null,buyPressure:.55,
 volMcap:1,change1h:3,intelWalletsAtT0:0,chart:values.map((mc,i)=>({mc,t:i+1}))
 })
}
it("recognizes reclaim on confirmation and ignores later ticks",()=>{
 expect(forecast([100,40,110]).dipRecovery?.active).toBe(false)
 expect(forecast([100,40,50,110]).dipRecovery?.active).toBe(true)
})
it("reports unavailable liquidity and ordered horizons",()=>{
 const f=forecast([100,40,50])
 expect(f.dataGaps.join(" ")).toMatch(/liquidity/i)
 expect(f.risk1h!.pDrop70).toBeLessThanOrEqual(f.risk6h!.pDrop70)
 expect(f.risk6h!.pDrop70).toBeLessThanOrEqual(f.risk24h!.pDrop70)
})