import type { ThesisReceipt } from "@/lib/research/qualitative";
import { usd } from "./format";
import type { WalletBuyHistory, WalletHistoryDays } from "./wallet-participation";
const valid=(at:number|null|undefined):at is number=>typeof at==="number"&&Number.isFinite(at)&&at>0;
function earliest<T>(rows:readonly T[],at:(r:T)=>number|null){return rows.filter(r=>valid(at(r))).sort((a,b)=>at(a)!-at(b)!)[0];}
export function receiptTiming(theses:readonly ThesisReceipt[],lockAt:number|null,hit2xAt:number|null){
  const archived=theses.filter(t=>t.receiptKind==="archive"&&valid(t.receivedAt));
  const describe=(at:number|null,name:string)=>{
    if(!valid(at))return "No timestamp for "+name+".";
    const published=theses.filter(t=>valid(t.publishedAt)&&t.publishedAt<=at).length;
    const captured=archived.filter(t=>t.receivedAt!<=at).length;
    const other=theses.filter(t=>t.receiptKind!=="archive"&&valid(t.receivedAt)&&t.receivedAt<=at).length;
    return published+" published · "+captured+" archived receipts · "+other+" cache/report receipts by "+name+". Earlier publication alone does not prove Keel had the evidence.";
  };
  return {lockMessage:describe(lockAt,"lock"),milestoneMessage:describe(hit2xAt,"recorded 2× milestone")};
}
/** Same retained receipt cohort as the paginated buyer history card; never count its visible rows. */
export function briefWalletEvidence(data:WalletBuyHistory|null,days:WalletHistoryDays){
  const count=(n:number)=>`${data?.truncated?"≥":""}${n}`;
  const first=data?.page===1&&!data.truncated?data.rows[0]:undefined;
  const firstAt=first?.firstBuyAt;
  return {days,available:data!==null,distinct:data?count(data.totalWallets):"Unavailable",buys:data?count(data.totalBuyTx):"Unavailable",enabledNonSniper:data?count(data.intelSubset):"Unavailable",asOf:data?.asOf??null,
    earliest:first&&valid(firstAt)&&firstAt>=data!.from&&firstAt<=data!.asOf?{at:firstAt,days}:null};
}
export function buildBriefTimeline(input:{firstWallet:{at:number;days:WalletHistoryDays}|null;lockAt:number|null;lockMc:number|null;hit2xAt:number|null;peakAt:number|null;peakMc:number|null;theses:readonly ThesisReceipt[]}){
  const rows:{id:string;at:number;label:string;detail:string}[]=[];
  const add=(id:string,at:number|null|undefined,label:string,detail:string)=>{if(valid(at))rows.push({id,at,label,detail});};
  if(input.firstWallet)add("wallet",input.firstWallet.at,"Earliest dated retained tracked-wallet buy",`Event time · selected ${input.firstWallet.days}d window; not necessarily first on-chain buy`);
  add("lock",input.lockAt,"Frozen lock",usd(input.lockMc));
  const firstPost=earliest(input.theses,t=>t.publishedAt);
  if(firstPost)add("published",firstPost.publishedAt,"Earliest retained thesis publication","@"+firstPost.handle+" · publication, not receipt");
  const firstReceipt=earliest(input.theses,t=>t.receivedAt);
  if(firstReceipt)add("receipt",firstReceipt.receivedAt,"Earliest recorded thesis receipt",firstReceipt.receiptKind==="archive"?"First retained archive receipt":firstReceipt.receiptKind+" receipt · original first capture unknown");
  if(valid(input.lockAt)&&valid(input.hit2xAt)&&input.hit2xAt>=input.lockAt)add("double",input.hit2xAt,"Recorded 2× milestone","Frozen lock basis");
  if(valid(input.lockAt)&&valid(input.peakAt)&&input.peakAt>=input.lockAt)add("peak",input.peakAt,"Recorded lock peak",usd(input.peakMc));
  return rows.sort((a,b)=>a.at-b.at);
}

/** Compare retained receipt times, not publication timestamps or page render time. A newer
 * cache receipt is an update, not necessarily a different claim. */
export function reviewFreshness(asOf:string|null,hasResult:boolean,receipts:readonly (number|null|undefined)[]){
  const at=asOf?Date.parse(asOf):null;
  const latest=receipts.filter(valid).reduce<number|null>((a,b)=>a==null||b>a?b:a,null);
  return {asOf:valid(at)?at:null,latest,message:!hasResult?"No AI interpretation has been saved.":!valid(at)?"AI evidence cutoff unavailable.":latest!=null&&latest>at?"Newer evidence receipt exists; saved AI review may not reflect it.":"No newer retained receipt observed; review uses its stated evidence cutoff."};
}

/** Bounded retained evidence, not an estimate of the whole social feed.
 * Publication windows and actual archived receipts are intentionally separate. */
export function lifecycleEvidence(theses:readonly ThesisReceipt[],now:number,milestones:readonly {kind:string;at:string}[]){
  const hour=3600000, validTime=(x:number|null):x is number=>valid(x)&&x<=now;
  const window=(from:number,to:number)=>{
    const rows=theses.filter(t=>validTime(t.publishedAt)&&t.publishedAt>from&&t.publishedAt<=to);
    return {posts:rows.length,authors:new Set(rows.map(t=>t.handle.trim().toLowerCase()).filter(x=>x&&x!=="unknown")).size};
  };
  const events=milestones.filter(m=>["new_peak","gain_2x","gain_3x","gain_5x","dip","giveback","recovery","dead"].includes(m.kind)).map(m=>({...m,time:Date.parse(m.at)})).filter(m=>validTime(m.time)).sort((a,b)=>b.time-a.time);
  const last=events[0]??null;
  const archives=theses.filter(t=>t.receiptKind==="archive"&&validTime(t.receivedAt));
  return {recent:window(now-6*hour,now),previous:window(now-12*hour,now-6*hour),day:window(now-24*hour,now),
    recentReceipts:archives.filter(t=>t.receivedAt!>now-6*hour).length,
    last,afterEvent:last?archives.filter(t=>t.receivedAt!>last.time).length:null,
    latest:theses.filter(t=>validTime(t.publishedAt)).sort((a,b)=>b.publishedAt!-a.publishedAt!).slice(0,3)};
}
