import {getDb} from "@/lib/db";
import {sql} from "drizzle-orm";
import {asRows} from "@/lib/db/rows";
export const runtime="nodejs";
export const dynamic="force-dynamic";
/** Stored receipt feed only. No provider call, scoring, enrichment or write. */
export async function GET(request:Request){
 const raw=new URL(request.url).searchParams.get("limit")??"20";
 if(!/^\d{1,2}$/.test(raw)||Number(raw)<1||Number(raw)>50)return Response.json({error:"limit 1–50"},{status:400});
 try{
  const db=await getDb();
  const rows=asRows(await db.execute(sql`SELECT w.mint,t.symbol,t.name,t.image_url,w.status,w.last_attempt_at,w.last_success_at,
   w.thesis_count,w.newest_thesis_at,left(w.research_note,300) AS research_note FROM keel_research_watch w JOIN tokens t USING(mint)
   WHERE w.enrolled_at BETWEEN now()-interval '24 hours' AND now()
     AND w.last_attempt_at BETWEEN now()-interval '24 hours' AND now()
   ORDER BY w.last_attempt_at DESC,w.mint LIMIT ${Number(raw)}`));
  return Response.json({items:rows,source:"retained FOMO research receipt",coverage:"bounded recent sample; missing is not zero",recordOnly:true},{headers:{"Cache-Control":"no-store"}});
 }catch{return Response.json({error:"Stored FOMO receipts unavailable."},{status:503,headers:{"Cache-Control":"no-store"}});}
}
