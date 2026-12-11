import { replayOutcome } from "./outcomes";
import { recovery } from "./recovery";
import { actionablePrice } from "./late";

type Entry = Parameters<typeof recovery>[0];
type Tick = Parameters<typeof recovery>[1][number];

export function evaluateLock(entry:Entry, ticks:readonly Tick[], asOf:number) {
  const valid=ticks.filter(t=>t.mint===entry.mint && t.pool===entry.pool && t.id &&
    t.unit==="USD" && !t.stale && t.availableAt<=asOf && t.availableAt>=t.observedAt &&
    t.observedAt>entry.at && Number.isFinite(t.marketCap) && t.marketCap>0)
    .sort((a,b)=>a.availableAt-b.availableAt);
  const seen=new Set<string>();
  const series=valid.filter(t=>{
    if(seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  });
  const baseline=replayOutcome(series,entry,asOf);
  const path=recovery(entry,series,asOf);
  if(!path.bounce || path.ambiguous) return {baseline,path};
  const price=actionablePrice(entry,path.bounce.at,
    series.map(t=>({...t,receivedAt:t.availableAt})),asOf);
  if(price.status!=="priced") return {baseline,path,price};
  const remaining=entry.at+21600000-price.at;
  return {baseline,path,price,
    originalWindow:remaining>0?replayOutcome(series,price,asOf,remaining):null,
    afterRecovery:replayOutcome(series,price,asOf)};
}

function ratio(hits:number,total:number) {
  if(!total) return {hits,total,rate:null,interval:null};
  const rate=hits/total;
  const z=1.95996398454;
  const scale=1+z*z/total;
  const center=(rate+z*z/(2*total))/scale;
  const delta=z*Math.sqrt(rate*(1-rate)/total+z*z/(4*total*total))/scale;
  return {hits,total,rate,interval:[Math.max(0,center-delta),Math.min(1,center+delta)]};
}

export function summarize(statuses:readonly ReturnType<typeof replayOutcome>["status"][]) {
  const count=(status:typeof statuses[number])=>statuses.filter(s=>s===status).length;
  const wins=count("win"), stops=count("stop"), unpriced=count("unpriced");
  return {wins,stops,unpriced,pending:count("pending"),expired:count("expired"),
    insufficient:count("insufficient"),ambiguous:count("ambiguous"),
    eligible:ratio(wins,statuses.length),priced:ratio(wins,statuses.length-unpriced),
    resolved:ratio(wins,wins+stops)};
}
