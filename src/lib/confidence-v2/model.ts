export type Evidence = {
  mc:number; liq:number|null; rankMc:number|null; rankLiq:number|null; ageHours:number; v1:number|null; pending:boolean;
  risk:number|null; top:number|null; insiders:number|null; revoked:boolean|null; safetyFresh:boolean;
  holders:number|null; priorHolders:number|null; peakHolders:number|null; priorMc:number|null;
  priorLiq:number|null; peakMc:number|null; peakLiq:number|null; buyShare:number|null;
  buys:number|null; sells:number|null; vol5:number|null; vol60:number|null;
  graduated:boolean; migrationObserved:boolean; walletCount:number; theses:number|null;
  bundler:number|null; dev:number|null; rankFresh:boolean; matchingHistory:boolean; quoteRankGapMs:number|null;
};
const clamp=(x:number)=>Math.max(0,Math.min(1,x));
const ramp=(x:number|null,a:number,b:number)=>x==null?0:clamp((x-a)/(b-a));
const ratio=(a:number|null,b:number|null)=>a!=null&&b!=null&&b>0?a/b:null;
export function scoreV2(x:Evidence){
  const growth=ratio(x.holders,x.priorHolders), move=ratio(x.rankMc,x.priorMc), liquidityChange=ratio(x.rankLiq,x.priorLiq);
  const retention=ratio(x.holders,x.peakHolders), liqRetention=ratio(x.rankLiq,x.peakLiq), mcRetention=ratio(x.rankMc,x.peakMc);
  const drawdown=mcRetention==null?null:Math.max(0,1-mcRetention);
  const securityKnown=x.safetyFresh&&x.risk!=null&&x.top!=null&&x.insiders!=null&&x.revoked!=null;
  const veto=(x.safetyFresh&&(x.revoked===false||(x.risk??0)>=70||(x.top??0)>=50||(x.insiders??0)>=30));
  // Each component is bounded; unknown is zero evidence, not evidence of safety.
  const parts={
    security:securityKnown&&!veto?15*(.4+.3*(1-ramp(x.top,15,50))+.3*(1-ramp(x.risk,10,70))):0,
    liquidity:8*ramp(x.liq,8500,30000)+4*ramp(ratio(x.liq,x.mc),.05,.25)+3*ramp(liqRetention,.4,.9),
    holders:5*ramp(x.holders,50,500)+5*ramp(growth,.95,1.5)+5*ramp(retention,.65,.95),
    trading:6*ramp(x.buyShare,.48,.65)+3*ramp(x.vol5,500,15000)+3*ramp(ratio(x.vol5,x.vol60),.03,.15),
    recovery:5*ramp(x.ageHours,0,12)+5*(drawdown!=null&&drawdown>=.25?ramp(retention,.65,.95):0)+5*(drawdown!=null&&drawdown>=.15?ramp(move,1,1.2):0),
    migration:x.graduated?5+(x.migrationObserved?5:0):0,
    wallets:Math.min(8,Math.max(0,x.walletCount)*4),
    timing:move!=null?7*ramp(move,.95,1.10)*(1-ramp(move,1.3,1.8)):0,
    // Thesis count is recorded, but no points until catalyst content is verified.
    narrative:0,
  };
  const sourceConflict=x.rankMc!=null&&x.rankMc>0&&Math.abs(x.mc-x.rankMc)/Math.max(x.mc,x.rankMc)>.20;
  const asynchronous=x.quoteRankGapMs==null||x.quoteRankGapMs>5*60000;
  const evidence=Math.min(sourceConflict||asynchronous?65:100, 20+(securityKnown?25:0)+(x.rankFresh?10:0)+(x.matchingHistory?20:0)+(x.holders!=null&&retention!=null?10:0)+(x.buyShare!=null&&x.vol5!=null?10:0)+(x.liq!=null?5:0));
  const score=Math.round(Object.values(parts).reduce((a,b)=>a+b,0));
  const flowRisk=x.bundler!=null&&x.bundler>=.4;
  const inBand=x.mc>=11000&&x.mc<=15000000&&x.liq!=null&&x.liq>=8500;
  const lifecycle=x.migrationObserved?"Graduated after capture":drawdown!=null&&drawdown>=.25?(move!=null&&move>=1.08?"Recovery watch":"Correction"):move!=null&&move>=1.5?"Expansion watch":"Observation";
  const label=veto?"Risk veto":!inBand?"Outside entry conditions":sourceConflict?"Cross-source discrepancy":asynchronous?"Evidence pending":!securityKnown||evidence<70||!x.matchingHistory||x.pending?"Evidence pending":flowRisk?"Crowded activity":score>=65?"Conviction watch":lifecycle;
  return {score,evidence,label,parts,drawdown,retention,liqRetention,growth,move,liquidityChange,lifecycle,flowRisk,sourceConflict,asynchronous,veto,inBand,qualified:label==="Conviction watch"};
}
