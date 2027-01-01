import {getDb} from "@/lib/db";
import {candidates,inbox} from "@/lib/signals/store";
import Radar from "./radar";
import "./radar.css";
export const dynamic="force-dynamic";
export const metadata={title:"Entry signals · Keel"};
async function snapshot(){
  const now=Date.now(),db=await getDb().catch(()=>null);
  if(!db)return {now,rows:null,signals:null};
  const [rows,signals]=await Promise.all([candidates(db,now).catch(()=>null),inbox(db).catch(()=>null)]);
  return {now,rows,signals};
}
export default async function Scores({searchParams}:{searchParams:Promise<{view?:string}>}){
  const [data,sp]=await Promise.all([snapshot(),searchParams]);
  const initialKind=sp.view==="alerts"?"Alerts":"Ranked";
  return <Radar {...data} key={initialKind} initialKind={initialKind}/>;
}
