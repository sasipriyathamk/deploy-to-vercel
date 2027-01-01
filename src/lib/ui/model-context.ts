import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asRows} from "@/lib/db/rows";
export type ModelContext={mint:string;v2_score:number|null;v2_label:string|null;v2_evidence:number|null;v2_quote_at:string|null;v2_evaluated_at:string|null;v2_revision:string|null;watch_mc:number|null;watch_at:string|null;watch_score:number|null;alert_mc:number|null;alert_at:string|null;alert_score:number|null;lock_mc:number|null;lock_at:string|null;lock_conf:number|null;setup_mc:number|null;setup_at:string|null;setup_journal_at:string|null;setup_score:number|null;setup_model:string|null};
export async function modelContexts(db:AppDb,mints:string[]):Promise<Record<string,ModelContext>>{
 if(!mints.length)return {};
 const ids=[...new Set(mints)].slice(0,600);
 const rows=asRows<ModelContext>(await db.execute(sql`
 WITH ids AS (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) mint)
 SELECT i.mint,v.score v2_score,v.label v2_label,v.evidence v2_evidence,v.quote_at v2_quote_at,v.evaluated_at v2_evaluated_at,v.details->>'revision' v2_revision,
 w.mc watch_mc,w.quote_at watch_at,w.score watch_score,a.surfaced_mc alert_mc,a.surfaced_at alert_at,a.score alert_score,
 c.entry_mcap_usd lock_mc,c.locked_at lock_at,c.entry_confidence lock_conf,
 j.mc setup_mc,j.observed_at setup_at,j.evaluated_at setup_journal_at,j.score setup_score,j.model setup_model
 FROM ids i LEFT JOIN conf80_locks c USING(mint)
 LEFT JOIN LATERAL(SELECT score,label,evidence,quote_at,evaluated_at,details FROM keel_confidence_v2 WHERE mint=i.mint ORDER BY bucket DESC LIMIT 1) v ON true
 LEFT JOIN LATERAL(SELECT mc,quote_at,score FROM keel_confidence_v2 WHERE mint=i.mint AND label='Conviction watch' AND details->>'revision'='2.1' ORDER BY bucket LIMIT 1) w ON true
 LEFT JOIN LATERAL(SELECT surfaced_mc,surfaced_at,score FROM keel_entry_signals_v1 WHERE mint=i.mint ORDER BY surfaced_at DESC LIMIT 1) a ON true
 LEFT JOIN LATERAL(SELECT mc,observed_at,evaluated_at,score,model FROM keel_lifecycle_research WHERE mint=i.mint AND model IN ('breakout','recovery','lock-review') ORDER BY (evaluated_at BETWEEN observed_at AND observed_at+interval '15 minutes') DESC,observed_at LIMIT 1) j ON true`));
 return Object.fromEntries(rows.map(r=>[r.mint,r]));
}
