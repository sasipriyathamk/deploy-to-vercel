import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";

export const dynamic="force-dynamic";
export default async function Study() {
  const revision=process.env.KEEL_BQ_REVISION;
  const key=process.env.KEEL_BQ_VIEW_KEY;
  if (!revision || !key || process.env.KEEL_BQ_DASHBOARD!=="1"
    || (await headers()).get("authorization")!=="Bearer "+key) notFound();
  const db=await getDb();
  const rows=asRows<{mint:string; snapshot:{decisions:Record<string,boolean|null>;score:number|null;reason:string|null}}>(
    await db.execute(sql`SELECT mint,snapshot FROM bq_frozen WHERE revision=${revision} ORDER BY recorded_at DESC,mint LIMIT 200`));
  const known=rows.filter(r=>r.snapshot.decisions.B!=null);
  return <main style={{maxWidth:900,margin:"auto",padding:20,overflowWrap:"anywhere"}}>
    <h1>Buyer Quality · {revision}</h1>
    <p>{rows.length} / 200 enrolled · {known.length} with timely momentum · {known.filter(r=>r.snapshot.decisions.B).length} at 95+</p>
    {rows.map(({mint,snapshot})=><details key={mint} style={{paddingBlock:12}}>
      <summary>{mint} · {snapshot.score??"—"} / 60 · {snapshot.reason??"View evidence"}</summary>
      <pre style={{whiteSpace:"pre-wrap"}}>{JSON.stringify(snapshot,null,2)}</pre>
    </details>)}
  </main>;
}
