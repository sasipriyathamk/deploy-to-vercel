import {getDb} from "@/lib/db";
import {modelContexts} from "@/lib/ui/model-context";
import {candidates,inbox,entryForMint} from "@/lib/signals/store";
import Radar from "./radar";
import "./radar.css";
export const dynamic="force-dynamic";
export const metadata={title:"Entry signals · Keel"};
async function snapshot(mint:string|null){
  const now=Date.now(),db=await getDb().catch(()=>null);
  if(!db)return {now,rows:null,signals:null,contexts:{}};
  const [base,signals,target]=await Promise.all([candidates(db,now).catch(()=>null),inbox(db,mint??undefined).catch(()=>null),mint?entryForMint(db,mint,now).catch(()=>null):null]);
  const rows=base&&target&&!base.some(r=>r.mint===target.mint)?[target,...base]:base;
  const contexts=await modelContexts(db,[...(rows??[]).map(r=>r.mint),...(signals??[]).map(a=>a.entry.mint)]).catch(()=>({}));
  return {now,rows,signals,contexts};
}
export default async function Scores({searchParams}:{searchParams:Promise<{view?:string;mint?:string}>}){
  const sp=await searchParams,mint=sp.mint&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(sp.mint)?sp.mint:null;const data=await snapshot(mint);
  const initialKind=sp.view==="alerts"?"Alerts":"Ranked";
  return <Radar {...data} key={initialKind+String(mint)} initialKind={initialKind} initialQuery={mint??""}/>;
}
