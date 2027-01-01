import {readTokenIdentities} from "@/lib/ui/token-identity";
import {TokenIdentity} from "@/components/ui/token-identity";
import Link from "next/link";
import { Shell } from "@/components/ui/shell";
import { AutoRefresh } from "@/components/ui/auto-refresh";
import { researchCoverage,horizons,baselines } from "@/lib/buyer-quality/research";
import { getDb } from "@/lib/db";
export const dynamic="force-dynamic";
const ist=(s:string|number|null)=>s?new Date(s).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"}):"Not received";
const multiple=(n:number|null)=>n===null?"—":n.toFixed(2)+"×";
export default async function Collection(){
  const {status,rows}=await researchCoverage(await getDb());
  const identities=await readTokenIdentities(rows.slice(0,100).map(r=>r.mint));
  return <Shell current="quality"><AutoRefresh seconds={60}/><section className="study">
    <h1>Buyer Quality · Research collection</h1>
    <p><Link href="/research/buyer-quality">Original scoring studies</Link> · 10-day enrollment, 7-day follow-up. No scoring changes.</p>
    <p>Start: {ist(status?.started??null)} IST · {rows.length} enrolled · {status?.receipts??0} source receipts · {status?.quotes??0} quote receipts (includes pre-lock watch collection)</p>
    <p>Last source receipt: {ist(status?.latest_receipt??null)} IST · Last quote: {ist(status?.latest_quote??null)} IST</p>
    <p>Entry fresh source: {rows.filter(r=>r.entry.some(s=>s.fresh)).length}/{rows.length} · Complete same-source shadow score: {rows.filter(r=>r.entry.some(s=>s.score!==null)).length}/{rows.length} · At least one market quote: {rows.filter(r=>r.quoteCount>0).length}/{rows.length}</p>
    <div className="card" style={{padding:12,overflowX:"auto"}}>
      <h2>Entry coverage by source</h2>
      <table><thead><tr><th>Source</th><th>Fresh</th><th>30m baseline</th><th>Complete</th></tr></thead><tbody>
      {["rank","info","watch"].map(source=>{const entries=rows.flatMap(r=>r.entry.filter(s=>s.source===source));return <tr key={source}><td>{source}</td><td>{entries.filter(s=>s.fresh).length}/{rows.length}</td><td>{entries.filter(s=>s.windows[3]).length}/{rows.length}</td><td>{entries.filter(s=>s.score!=null).length}/{rows.length}</td></tr>})}
      </tbody></table><p className="note">Missing baselines cannot be backfilled as if received at lock. Young or recently observed tokens may not have a full 30-minute history.</p>
    </div>
    <div className="card" style={{padding:12,display:"flex",flexWrap:"wrap",gap:16}}>
      {horizons.map((m,i)=><span key={m}>{m<60?m+"m":m<1440?m/60+"h":m/1440+"d"}: {rows.filter(r=>r.outcomes[i].status==="Observed").length}/{rows.filter(r=>r.outcomes[i].status!=="Pending").length} observed/due</span>)}
    </div>
    <p>Same-source baselines {baselines.join("/")}m; numbers are prospective receipts only. No quote or source does not mean zero activity. Wallet counts are parsed tracked-wallet events known before lock (last hour); no wallet identities shown.</p>
    <p>Showing latest {Math.min(rows.length,100)} of {rows.length} enrolled.</p>
    {rows.slice(0,100).map(r=><details key={r.mint} className="card" style={{padding:14,marginBottom:8,overflowWrap:"anywhere"}}>
      <summary><TokenIdentity row={{...r,...identities.get(r.mint)}}/> · ${Math.round(r.entryMc).toLocaleString("en-US")} · {ist(r.at)} IST · {r.quoteCount} quotes</summary>
      <p><Link href={"/tokens/"+encodeURIComponent(r.mint)}>Token details</Link> · {r.mint}</p>
      <p>Entry: {r.entry.map(s=>s.source+": "+(s.fresh?`${s.fields}/6 factors; baselines ${baselines.filter((_,i)=>s.windows[i]).join("/")||"none"}; shadow ${s.score??"—"}` : s.reason)).join(" · ")}</p>
      {r.followups.map(f=><p key={f.minutes}>+{f.minutes}m: {f.pending?"Pending":f.sources.map(s=>s.source+" "+(s.fresh?`${s.fields}/6; ${s.score??"unscored"}` : s.reason)).join(" · ")}</p>)}
      <p>Known wallet buys/sells {r.walletBuys}/{r.walletSells} · Unique buyers {r.uniqueBuyers} · SOL buy/sell {r.solBuy?.toFixed(2)??"—"}/{r.solSell?.toFixed(2)??"—"}</p>
      <p>Observed high/low: {multiple(r.peak)} / {multiple(r.low)}</p>
      <div style={{display:"flex",flexWrap:"wrap",gap:12}}>{r.outcomes.map((o,i)=><span key={i}>{horizons[i]}m: {o.multiple===null?o.status:multiple(o.multiple)}</span>)}</div>
    </details>)}
    {!rows.length&&<p>Waiting for first eligible prospective locks.</p>}
  </section></Shell>;
}
