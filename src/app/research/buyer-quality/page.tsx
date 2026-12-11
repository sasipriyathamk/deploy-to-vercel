import Link from "next/link";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { Shell } from "@/components/ui/shell";

export const dynamic="force-dynamic";
type Row={mint:string;symbol:string|null;score:number|null;at:number;mc:number;momentum:number|null};
export default async function Study(){
  const db=await getDb();
  const rows=asRows<Row>(await db.execute(sql`
    SELECT f.mint,t.symbol,(f.snapshot->>'score')::int score,
      (f.snapshot->'lock'->>'at')::float8 at,
      (f.snapshot->'lock'->>'marketCap')::float8 mc,
      (f.snapshot->>'momentum')::int momentum
    FROM bq_frozen f LEFT JOIN tokens t ON f.mint=t.mint
    WHERE revision='bq-v1' ORDER BY at DESC,f.mint LIMIT 200`));
  const scored=rows.filter(r=>r.score!=null);
  return <Shell current="quality">
    <section style={{maxWidth:1050,margin:"auto",padding:"24px 12px"}}>
      <h1>Buyer Quality</h1>
      <p>Participation and distribution at the first eligible lock · Checked every 10 minutes</p>
      <div style={{display:"flex",flexWrap:"wrap",gap:12,marginBlock:22}}>
        {[[rows.length+" / 200","Enrolled"],[scored.length,"Complete scores"],[scored.filter(r=>Number(r.score)>=40).length,"Scored 40+ / 60"]].map(([n,label])=>
          <div key={label} style={{flex:"1 1 140px",padding:18,border:"1px solid #73849a55",borderRadius:14}}>
            <strong style={{display:"block",fontSize:26}}>{n}</strong>{label}</div>)}
      </div>
      {!rows.length && <p>Waiting for new eligible locks. Earlier tokens are excluded from this study.</p>}
      {rows.map(r=><Link key={r.mint} href={"/tokens/"+encodeURIComponent(r.mint)}
        style={{display:"flex",gap:16,flexWrap:"wrap",alignItems:"center",padding:"18px 0",borderTop:"1px solid #73849a55",color:"inherit"}}>
        <span style={{flex:"1 1 170px",overflowWrap:"anywhere"}}><b>{r.symbol||"Token"}</b><br/>{r.mint.slice(0,6)}…{r.mint.slice(-6)}</span>
        <span>{new Date(r.at).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"})} IST</span>
        <span>Entry ${Math.round(r.mc).toLocaleString("en-US")}</span>
        <span>Momentum {r.momentum??"—"}</span>
        <strong style={{color:r.score!=null&&r.score>=40?"#16b981":"inherit"}}>{r.score==null?"Incomplete":r.score+" / 60"}</strong>
      </Link>)}
      <p>Incomplete means evidence was missing or stale at lock. Open a token to see its latest score.</p>
    </section>
  </Shell>;
}
