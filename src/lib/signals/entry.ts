import {validMarketReceipt,trueMarketCap,type MarketReceipt} from "@/lib/logic/market-receipt.mjs";
import {conf80LockVeto} from "@/lib/logic/lock-vetoes";

export const TTL=300000;
export const MIN_SCORE=80;
export const weights=[25,20,20,15,15,5] as const;
export const labels=["Confidence","Liquidity","Buy pressure","Volume pace","Price trend","Flow"];
export type Check={receipt:MarketReceipt|null;at:number;buys:number|null;sells:number|null;volume:number|null};
export type Input={
  revision?:string;mint:string;symbol:string|null;conf:number;pending:boolean;receipt:MarketReceipt|null;
  cap:number|null;liq:number|null;price:number|null;at:number;checks:Check[];
  wallets:number;lockConf:number|null;lockCap:number|null;lockAt:number|null;
  blocked:boolean;top:number|null;insiders:number|null;share:number|null;holders:number|null;
  rug:number|null;rugAt:number;revoked:boolean;born:number;flow:number|null;flowAt:number;
};
const ramp=(x:number,a:number,b:number)=>Math.max(0,Math.min(1,(x-a)/(b-a)));
const positive=(x:number|null):x is number=>x!=null&&Number.isFinite(x)&&x>0;
function direct(r:MarketReceipt|null,mint:string,now:number,age:number):r is MarketReceipt{
  return !!r&&validMarketReceipt(r,mint,now,age)&&r.source==="dexscreener"&&
    r.scope==="pool"&&r.capOrigin==="dexscreener.marketCap"&&positive(trueMarketCap(r))&&positive(r.fields.price);
}
export function evaluateEntry(x:Input,now:number){
  const r=x.receipt,mc=x.cap,liq=x.liq;
  const match=direct(r,x.mint,now,3600000)&&r.observedAt===x.at&&r.fields.mc===mc&&
    r.fields.liq===liq&&r.fields.price===x.price;
  const recent=match&&now-x.at<=TTL;
  const checks=x.checks.filter(c=>direct(c.receipt,x.mint,now,3600000)&&c.receipt.pool===r?.pool&&
    c.at>=c.receipt.receivedAt&&c.at<=now).sort((a,b)=>b.receipt!.observedAt-a.receipt!.observedAt);
  const same=checks.filter(c=>c.receipt!.observedAt===x.at);
  const data=same[0];
  const conflict=checks.some(c=>c.receipt!.observedAt>x.at)||same.some(c=>
    c.receipt!.fields.mc!==mc||c.receipt!.fields.liq!==liq||c.receipt!.fields.price!==x.price||
    c.buys!==data.buys||c.sells!==data.sells||c.volume!==data.volume);
  const prev=checks.find(c=>x.at-c.receipt!.observedAt>=30000&&x.at-c.receipt!.observedAt<=900000)?.receipt;
  const prior=prev&&!checks.some(c=>c.receipt!.observedAt===prev.observedAt&&
    (c.receipt!.fields.mc!==prev.fields.mc||c.receipt!.fields.price!==prev.fields.price))?prev:null;
  const move=prior&&positive(prior.fields.mc)&&positive(mc)?100*(mc/prior.fields.mc-1):null;
  const priceMove=prior&&positive(prior.fields.price)&&positive(x.price)?100*(x.price/prior.fields.price-1):null;
  const b=data?.buys,s=data?.sells,v=data?.volume,h=r?.fields.volH1??null;
  const trades=b!=null&&s!=null&&Number.isSafeInteger(b)&&Number.isSafeInteger(s)&&b>=0&&s>=0?b+s:0;
  const share=trades>0?b!/trades:null;
  const pace=positive(v)&&positive(h)&&v<=h?12*v/h:null;
  const flow=x.flowAt>0&&x.flowAt<=now&&now-x.flowAt<=900000&&x.flow!=null&&x.flow>=0&&x.flow<=100?x.flow:null;
  const parts=[
    Math.round(25*ramp(x.conf,60,95)),
    positive(liq)&&positive(mc)?Math.round(12*ramp(liq,0,20000)+8*ramp(liq/mc,0,.25)):0,
    share==null?0:Math.round(20*ramp(share,.4,.65)*Math.min(1,trades/20)),
    pace==null?0:Math.round(15*ramp(pace,.3,1.8)),
    move==null?0:Math.round(15*ramp(move,-4,6)*(1-ramp(move,20,40))),
    flow==null?0:Math.round(flow/20)
  ];
  const score=recent&&!conflict&&positive(mc)&&positive(liq)?parts.reduce((a,b)=>a+b,0):null;
  const reasons:string[]=[];
  if(!match||conflict)reasons.push("Quote mismatch or missing direct pool evidence");
  else if(!recent)reasons.push("Quote older than 5 minutes");
  if(!positive(mc)||mc<11000||mc>600000)reasons.push("MC outside $11K–$600K");
  if(!positive(liq)||liq<8500)reasons.push("Need $8,500 liquidity");
  if(x.blocked)reasons.push("Excluded, held or flagged evidence");
  if(x.pending)reasons.push("Confidence awaiting confirmation");
  const multi=x.wallets>=2&&x.conf>=80;
  const lock=x.lockConf!=null&&x.lockConf>=85&&x.conf>=85&&x.lockAt!=null&&x.lockAt<=now&&
    positive(x.lockCap)&&x.lockCap>=11000&&x.lockCap<=600000;
  if(!multi&&!lock)reasons.push("Need 85+ at lock and now, or 80+ with two tracked buyers");
  if(!x.revoked||x.top==null||x.top<0||x.rug==null||x.rug<0||!x.born||x.born>now||x.rugAt<=0||x.rugAt>now||now-x.rugAt>3600000||
    (x.share==null&&(x.insiders==null||x.insiders>=80)))reasons.push("Incomplete or stale safety checks");
  const veto=conf80LockVeto({now:new Date(now),firstSeenAt:new Date(x.born),mcapUsd:mc,
    volH1:h,priceChangeH1:r?.fields.changeH1,rugcheckNormalised:x.rug,top10Pct:x.top,
    graphInsiders:x.insiders,insiderSupplyPct:x.share,totalHolders:x.holders});
  if(r?.fields.changeH1==null)reasons.push("Missing hourly price change");
  if(veto)reasons.push("Risk check · "+veto.replaceAll("_"," "));
  if(share==null||trades<10||share<.52)reasons.push("Need 10 swaps and 52% buys over 5m");
  if(pace==null||pace<.8)reasons.push("5m volume below pace or missing");
  if(move==null||priceMove==null)reasons.push("Need a second same-pool quote 30s–15m apart");
  else if(move<=0||move>30||priceMove<=0||priceMove>30||Math.abs(priceMove-move)>5)
    reasons.push("Move declining, extended or inconsistent");
  if(score!=null&&score<MIN_SCORE)reasons.push("Score below 80");
  return {mint:x.mint,symbol:x.symbol,at:x.at,mc,liq,conf:x.conf,score,parts,reasons,
    ready:score!=null&&score>=MIN_SCORE&&reasons.length===0,share,trades,pace,move,flow,
    wallets:x.wallets,lockCap:x.lockCap,lockConf:x.lockConf,priorAt:prior?.observedAt??null,
    pool:r?.pool??null,price:x.price,volume:v??null,revision:x.revision};
}
export type Entry=ReturnType<typeof evaluateEntry>;
