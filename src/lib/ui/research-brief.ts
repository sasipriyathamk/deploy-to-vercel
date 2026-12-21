import type { ThesisReceipt } from "@/lib/research/qualitative";
import { usd } from "./format";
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
export function buildBriefTimeline(input:{wallets:readonly {wallet:string;label:string;at:number;sol:number|null}[];lockAt:number|null;lockMc:number|null;hit2xAt:number|null;peakAt:number|null;peakMc:number|null;theses:readonly ThesisReceipt[]}){
  const rows:{id:string;at:number;label:string;detail:string}[]=[];
  const add=(id:string,at:number|null|undefined,label:string,detail:string)=>{if(valid(at))rows.push({id,at,label,detail});};
  const firstWallet=earliest(input.wallets,w=>w.at);
  if(firstWallet)add("wallet",firstWallet.at,"First retained tracked-wallet buy",firstWallet.label+" · "+(firstWallet.sol==null?"sum unavailable":firstWallet.sol.toFixed(2)+" SOL total retained (not necessarily first transaction)"));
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
