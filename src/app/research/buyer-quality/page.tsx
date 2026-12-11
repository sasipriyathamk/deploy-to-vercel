import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";

export const dynamic="force-dynamic";
const path="/research/buyer-quality";
function sign(key:string,expires:string) {
  return createHmac("sha256",key).update(path+"|"+expires).digest("hex");
}
function equal(a:string,b:string) {
  const x=Buffer.from(a),y=Buffer.from(b);
  return x.length===y.length && timingSafeEqual(x,y);
}
async function login(data:FormData) {
  "use server";
  const key=process.env.KEEL_BQ_VIEW_KEY;
  const jar=await cookies();
  const valid=key && equal(String(data.get("password")??""),key);
  const expires=String(Date.now()+3600000);
  jar.set("bq_session",valid ? expires+"."+sign(key,expires) : "invalid",
    {httpOnly:true,secure:true,sameSite:"strict",path,maxAge:valid?3600:30});
}
function unexpired(value:string) { return Number(value)>Date.now(); }
export default async function Study() {
  const revision=process.env.KEEL_BQ_REVISION;
  const key=process.env.KEEL_BQ_VIEW_KEY;
  if (!revision || !key || process.env.KEEL_BQ_DASHBOARD!=="1") notFound();
  const session=(await cookies()).get("bq_session")?.value??"";
  const [expires,signature]=session.split(".");
  if (!(unexpired(expires) && signature && equal(signature,sign(key,expires)))
      && !equal((await headers()).get("authorization")??"", "Bearer "+key)) {
    return <main style={{maxWidth:440,margin:"12vh auto",padding:24}}>
      <h1>Buyer Quality</h1><p>Private Keel research · Sign in for one hour</p>
      <form action={login} style={{display:"grid",gap:16}}>
        <label htmlFor="password">Dashboard password</label>
        <input id="password" type="password" name="password" autoComplete="current-password" required style={{padding:12}}/>
        <button style={{padding:12}}>Sign in</button>
        {session==="invalid" && <p role="alert">Incorrect password. Try again.</p>}
      </form></main>;
  }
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
