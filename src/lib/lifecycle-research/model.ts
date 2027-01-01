export type Point={at:number;mc:number;liq:number|null;holders:number|null;buyShare:number|null;confidence:number|null;venue:string|null;bundler:number|null;volume:number|null;source:"rank"|"direct";revoked:boolean|null;top:number|null;insiders:number|null;dev:number|null;wallets:number|null};
export type Context={current:Point;prior:Point|null;priorPeak:number|null;peakHolders:number|null;priorLow:number|null;firstSeen:number|null;curveSeen:boolean;lockAt:number|null;lockMc:number|null;lockConf:number|null};
export type Finding={model:"revival"|"breakout"|"migration"|"recovery"|"lock-review"|"correction";title:string;at:number;mc:number;score:number;rules:{name:string;value:string;pass:boolean}[];facts:{current:Point;prior:Point|null;mcGrowth:number|null;holderGrowth:number|null;liqGrowth:number|null;drawdown:number|null;holderRetention:number|null;ageHours:number|null};hypothetical:boolean};
const r=(a:number|null,b:number|null)=>a!=null&&b!=null&&b>0?a/b:null;
const ramp=(n:number|null,a:number,b:number)=>n==null?0:Math.max(0,Math.min(1,(n-a)/(b-a)));
const pc=(n:number|null)=>n==null?"Unknown":(n*100).toFixed(1)+"%";
const usd=(n:number|null)=>n==null?"Unknown":"$"+Math.round(n).toLocaleString("en-US");
const flag=(name:string,value:string,pass:boolean)=>({name,value,pass});
const curve=(v:string|null)=>!!v&&["pump","pumpfun","pump.fun","meteora_virtual_curve","meteoradbc","launchlab","raydium_launchlab","ray_launchpad"].includes(v.toLowerCase());
const amm=(v:string|null)=>!!v&&["pump_amm","pumpswap","pump.amm","ray_v4","ray_v2","ray_clmm","raydium","meteora_damm_v2","meteora_dlmm","meteora_dlmm_pro","meteora_amm","meteora","orca"].includes(v.toLowerCase());
export function evaluateLifecycle(x:Context):Finding[]{
 const c=x.current,p=x.prior,dt=p?(c.at-p.at)/60000:null,coherent=p!=null&&dt!=null&&dt>=3&&dt<=10&&c.venue!=null&&p.venue===c.venue&&p.source===c.source;
 const mcGrowth=coherent?r(c.mc,p!.mc):null,holderGrowth=coherent?r(c.holders,p!.holders):null,liqGrowth=coherent?r(c.liq,p!.liq):null;
 const drawdown=x.priorPeak!=null&&x.priorPeak>0?Math.max(0,1-c.mc/x.priorPeak):null,holderRetention=r(c.holders,x.peakHolders),ageHours=x.firstSeen!=null&&x.firstSeen<=c.at?(c.at-x.firstSeen)/3600000:null;
 const facts={current:c,prior:p,mcGrowth,holderGrowth,liqGrowth,drawdown,holderRetention,ageHours};
 const results:Finding[]=[];
 const band=c.mc>=11000&&c.mc<=15000000&&c.liq!=null&&c.liq>=8500;
 const safety=c.revoked===true&&c.top!=null&&c.top<.5&&c.insiders!=null&&c.insiders<.30;
 const emit=(model:Finding["model"],title:string,checks:Finding["rules"],hypothetical:boolean,required=true)=>{
   const score=Math.round(model==="breakout"||model==="revival"?
     25*ramp(mcGrowth,1,2.2)+20*ramp(holderGrowth,1,1.6)+20*ramp(liqGrowth,1,1.8)+15*ramp(c.buyShare,.5,.65)+10*ramp(c.holders,0,200)+10*ramp(c.confidence,50,90):
     model==="lock-review"?30*ramp(x.lockConf,70,95)+25*ramp(c.liq,8500,30000)+25*ramp(c.buyShare,.5,.7)+20*ramp(c.volume,0,20000):
     model==="recovery"?30*ramp(holderRetention,.65,1)+25*ramp(mcGrowth,1,1.3)+25*ramp(liqGrowth,.8,1.3)+20*ramp(c.buyShare,.5,.65):
     model==="migration"?50+25*ramp(c.liq,8500,30000)+25*ramp(c.holders,0,500):100*ramp(drawdown,.25,.75));
   if(required&&checks.every(v=>v.pass))results.push({model,title,at:c.at,mc:c.mc,score,rules:checks,facts,hypothetical});
 };
 if(c.source==="rank"){
  const expansion=[flag("Same venue · 3–10m",dt==null?"Unknown":dt.toFixed(1)+"m",coherent),flag("MC ≥ 1.5×",pc(mcGrowth),mcGrowth!=null&&mcGrowth>=1.5),flag("Holders ≥ 1.3×",pc(holderGrowth),holderGrowth!=null&&holderGrowth>=1.3),flag("Liquidity ≥ 1.3×",pc(liqGrowth),liqGrowth!=null&&liqGrowth>=1.3),flag("MC & liquidity band",usd(c.liq),band),flag("Buy pressure ≥ 55%",pc(c.buyShare),c.buyShare!=null&&c.buyShare>=.55)];
  const breakout=[...expansion,flag("At least 100 holders",String(c.holders??"Unknown"),(c.holders??0)>=100),flag("Stored V1 ≥70",String(c.confidence??"Unknown"),(c.confidence??0)>=70)];
  emit("breakout","Aggressive breakout watch",breakout,true);
  if(!breakout.every(v=>v.pass))emit("revival","Revival after early weakness",[...expansion,flag("50+ holders",String(c.holders??"Unknown"),(c.holders??0)>=50),flag("Earlier MC below 75% of prior peak",usd(x.priorLow),x.priorLow!=null&&x.priorPeak!=null&&x.priorLow<=x.priorPeak*.75),flag("Stored V1 ≥60",String(c.confidence??"Unknown"),(c.confidence??0)>=60)],false);
  emit("migration","Migration observed",[flag("Curve history after capture",String(x.curveSeen),x.curveSeen),flag("AMM venue",c.venue??"Unknown",amm(c.venue)),flag("Previous curve venue",p?.venue??"Unknown",!!p&&curve(p.venue)),flag("MC & liquidity band",usd(c.liq),band)],false);
  const priorDd=p&&x.priorPeak?1-p.mc/x.priorPeak:null;
  emit("recovery","Holder-retention recovery watch",[flag("Same venue · 3–10m",dt==null?"Unknown":dt.toFixed(1)+"m",coherent),flag("Prior price correction ≥25%",pc(priorDd),priorDd!=null&&priorDd>=.25),flag("Holder retention ≥85%",pc(holderRetention),holderRetention!=null&&holderRetention>=.85),flag("Rebound 8–30%",pc(mcGrowth),mcGrowth!=null&&mcGrowth>=1.08&&mcGrowth<=1.30),flag("Liquidity stable or rising",pc(liqGrowth),liqGrowth!=null&&liqGrowth>=1),flag("Buy pressure ≥50%",pc(c.buyShare),c.buyShare!=null&&c.buyShare>=.50),flag("MC & liquidity band",usd(c.liq),band)],true);
  emit("correction","Material correction",[flag("Same venue · 3–10m",dt==null?"Unknown":dt.toFixed(1)+"m",coherent),flag("MC fell ≥25% from recent peak",pc(drawdown),drawdown!=null&&drawdown>=.25),flag("First crossing of drawdown band",pc(priorDd),priorDd!=null&&priorDd<.25)],false);
 }else{
  const lockRatio=r(c.mc,x.lockMc);
  emit("lock-review","Higher-conviction lock review",[flag("Lock already recorded within 10m",x.lockAt==null?"Unknown":((c.at-x.lockAt)/60000).toFixed(1)+"m",x.lockAt!=null&&c.at>=x.lockAt&&c.at-x.lockAt<=600000),flag("Lock confidence ≥85",String(x.lockConf??"Unknown"),(x.lockConf??0)>=85),flag("Within 20% of frozen MC",pc(lockRatio),lockRatio!=null&&lockRatio>=.8&&lockRatio<=1.2),flag("MC & liquidity band",usd(c.liq),band),flag("5m buys ≥60%",pc(c.buyShare),c.buyShare!=null&&c.buyShare>=.60),flag("5m volume ≥$5K",usd(c.volume),(c.volume??0)>=5000)],true);
 }
 // Reported safety is context, not a substitute for the live entry veto.
 return results.map(e=>({...e,rules:[...e.rules,flag("Provider safety context (informational)",safety?"Reported checks clear":"Incomplete or adverse",safety)]}));
}
