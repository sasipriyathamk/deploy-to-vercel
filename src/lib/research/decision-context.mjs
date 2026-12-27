import {contextSql} from "./signal-sources.mjs";
import {capture,eligible,path} from "./signal-quality.mjs";
import {recall} from "./episode-recall.mjs";
import {RESEARCH_POLICY_VERSION as version} from "./version.mjs";

export async function contexts(events,query) {
  const batch=events.filter(e=>e.facts?.source==="tracked" && e.facts.lockId &&
    Number.isSafeInteger(e.at) && e.mint===e.facts.mint).slice(0,18);
  if(!batch.length) return [];
  const keys=batch.map(({mint,at,facts})=>({mint,id:String(facts.lockId),ms:at,pair:facts.pair}));
  const rows=await query(contextSql,[JSON.stringify(keys),version]);
  return rows.map(row=>{
    const event=batch.find(e=>e.mint===row.mint && String(e.facts.lockId)===row.id && e.at===Number(row.ms));
    if(!event || !eligible(row.locked_at,event.at)) return null;
    const {facts:q,at}=event;
    const change=(v,b)=>Number.isFinite(v) && v>0 && b>0 ? 100*(v/b-1) : null;
    const [posts,authors,received]=row.discussion || [];
    return {version,mode:"reconstructed-shadow",mint:event.mint,id:row.id,at,attempt:q.attempt,
      reviewed:!!q.routesLog?.length,locked:row.locked_at,mc:row.mc,
      pricePct:change(q.price,row.baseline),depthPct:change(q.liq,row.depth),
      capture:capture(row,at),rankProxy:path(row.ranks,at),samePool:path(row.history,at),
      fomo:posts && eligible(received,at)?{posts,authors,received}:null,
      research:eligible(row.ai?.[0],at)?row.ai:null,recall:recall(row.prior,at),
      profileMatch:null,forecast:null};
  }).filter(Boolean);
}
