import Link from "next/link";
import { unstable_cache } from "next/cache";
import { Shell } from "@/components/ui/shell";
import { getDb } from "@/lib/db";
import { study, walletPairs, captureStatus } from "@/lib/diamond/study";
import { targets } from "@/lib/diamond/engine";
import { istDateTime, usd } from "@/lib/ui/format";
import s from "./study.module.css";
import StudyRefresh from "./StudyRefresh";
import { errorCode } from "@/lib/diamond/journal";

export const dynamic="force-dynamic";
export const metadata={title:"Keel · Forward study"};
const read = unstable_cache(async()=>{const db=await getDb();const rows=await study(db);return {rows,pairs:await walletPairs(db,rows),status:await captureStatus(db)};},["diamond-study-v2"],{revalidate:60});
const x = (n:number|null) => n==null?"—":n.toFixed(2)+"×";
export default async function StudyPage(){
  let result:Awaited<ReturnType<typeof read>>;
  try { result=await read(); } catch (error) {
    console.error("[diamond] study read failed",errorCode(error));
    return <Shell current="/diamond"><section className={s.study}><Link href="/diamond">← Diamond Radar</Link><h1>Forward study</h1><div role="alert" className={s.box}>Study data unavailable. Database read will retry automatically. No outcome counts are inferred.</div><StudyRefresh/></section></Shell>;
  }
  const {rows,pairs,status}=result;
  const kinds=[...new Set(rows.map(r=>r.kind))].sort();
  return <Shell current="/diamond"><section className={s.study}>
    <Link href="/diamond">← Diamond Radar</Link>
    <h1>Forward study</h1><StudyRefresh/>
    <div className={s.box} role="status">{status ? <>Journal: {status.error_code ? "Capture failed · "+status.error_code : status.completed_at ? "Last capture "+istDateTime(new Date(status.completed_at).getTime()) : "Capture in progress"} · {status.saved??0} new events · {status.followed??0} follow-up quotes</> : "No worker capture recorded yet."}</div>
    <p>First live signal per mint and catalyst · newest 500 · original lock $11K–$600K · IST</p>
    <p>Each signal freezes its own market cap from a quote up to five minutes old. Only readings after capture count. Replays stay out. Targets show observed peaks within 24 hours, including open cases. Missing quotes remain unknown.</p>
    {!rows.length ? <div className={s.box}>Waiting for the first eligible live signal. The existing live worker records new events automatically.</div> :
    <><div className={s.box}><table><caption>Milestones since signal</caption><thead><tr>
      {["Catalyst","Signals","Followed","24h quote",...targets.map(n=>n+"×"),"Below $5K"].map(k=><th key={k}>{k}</th>)}
    </tr></thead><tbody>{kinds.map(k=>{
      const group=rows.filter(r=>r.kind===k);
      return <tr key={k}><th>{k}</th><td>{group.length}</td><td>{group.filter(r=>r.count).length}</td>
        <td>{group.filter(r=>r.checkpoints[3].at).length} / {group.filter(r=>r.checkpoints[3].due).length} due</td>
        {targets.map(n=><td key={n}>{group.filter(r=>r.hitAt[n]).length}</td>)}
        <td>{group.filter(r=>r.firstBelow5k).length}</td></tr>;
    })}</tbody></table></div>
    <h2>Tracked-wallet combinations</h2>
    <p>Two or more shared token observations per pair, using buys ingested in the 30 minutes before the first selected signal per mint. Up to 16 distinct wallets per mint, top 30 by matched token count. Counts describe token outcomes, with missing follow-up shown separately.</p>
    {pairs.length?<div className={s.box}><table><thead><tr>{["Wallets","Matches","Followed","2×","Below $5K"].map(t=><th key={t}>{t}</th>)}</tr></thead>
    <tbody>{pairs.map((p,i)=><tr key={i}><th>{p.label}</th><td>{p.matches}</td><td>{p.followed}</td><td>{p.doubles}</td><td>{p.below5k}</td></tr>)}</tbody></table></div>:<div className={s.box}>No repeated pairs in the prospective cohort yet.</div>}
    <h2>Frozen evidence</h2>
    <p>15m, 1h, 6h and 24h use the first quote within 5, 10, 30 and 60 minutes after each checkpoint. Drawdown measures the largest sampled decline from a running peak. These observations exclude execution costs.</p>
    {rows.map(r=><details className={s.box} key={r.mint+r.kind}>
      <summary><strong>{r.symbol}</strong> · {r.kind} · {usd(r.entry_mc)} · {istDateTime(r.captured)} · Peak {x(r.peakX)}</summary>
      <p>{r.reason} · {r.snapshot.source} at {istDateTime(r.observed)}</p>
      <p>Liquidity {usd(r.snapshot.liq)} · Holders {r.snapshot.holders??"—"} · Tracked buyers {r.snapshot.wallets??"—"} · {r.snapshot.social||"No social evidence"}</p>
      <p>{r.checkpoints.map(c=>c.minutes+"m "+(c.due?x(c.multiple):"pending")).join(" · ")}</p>
      <p>{r.count} quotes · {r.gaps} gaps over 30m · Low {x(r.lowX)} · Drawdown {r.maxDrawdownPct==null?"—":r.maxDrawdownPct.toFixed(1)+"%"}</p>
      <Link prefetch={false} href={"/tokens/"+encodeURIComponent(r.mint)}>Inspect token ↗</Link>
    </details>)}</>}
  </section></Shell>;
}
