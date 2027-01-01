import {readTokenIdentities} from "@/lib/ui/token-identity";
import {TokenIdentity} from "@/components/ui/token-identity";
import Link from "next/link";
import { unstable_cache } from "next/cache";
import { Shell } from "@/components/ui/shell";
import { getDb } from "@/lib/db";
import { HORIZONS, RECOVERY_EVENT_LIMIT, RECOVERY_LOCK_LIMIT, readRecoveryStudy } from "@/lib/research/recoveries";
import s from "./recoveries.module.css";

export const preferredRegion="sin1";
export const dynamic="force-dynamic";
export const metadata={title:"Recovery study · Keel",description:"Independent post-lock recovery observations"};
const load=unstable_cache(async()=>readRecoveryStudy(await getDb()),["recovery-research-v1"],{revalidate:120});
const stamp=(v:string)=>new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",hour12:false}).format(new Date(v));
const money=(v:number)=>"$"+new Intl.NumberFormat("en-US",{notation:"compact",maximumFractionDigits:2}).format(v);
const labels=["15 min","1 hour","6 hours","24 hours"];
export default async function Recoveries(){
  let data:Awaited<ReturnType<typeof load>>;
  try{data=await load();}catch(error){console.error("[recovery-study]",error);return <Shell current="history"><div className={s.wrap}><Link href="/research/history">← History</Link><h1>Recovery study</h1><p>Stored recovery evidence is temporarily unavailable. Existing locks and monitoring are unaffected.</p></div></Shell>;}
  const identities=await readTokenIdentities(data.rows.map(r=>r.mint));
  return <Shell current="history"><div className={s.wrap}>
    <header><Link prefetch={false} href="/research/history">← Historical research</Link><h1>Post-lock recovery study</h1><p>Original locks remain unchanged. Recovery milestones are independent retrospective observations, not new locks or trades.</p><small>Evidence read {stamp(data.asOf)} IST · cached for 2 minutes · no external provider calls</small></header>
    <div className={s.stats}>
      <article><span>Sampled locks</span><strong>{data.locks}</strong><small>Latest {RECOVERY_LOCK_LIMIT} non-relocks in 7 days · $11K–$600K entry</small></article>
      <article><span>Lifecycle available</span><strong>{data.lifecycleCount}/{data.locks}</strong><small>Retained lifecycle records</small></article>
      <article><span>Recovery tokens</span><strong>{data.recoveryTokens}/{data.locks}</strong><small>At least one post-lock recovery</small></article>
      <article><span>Recovery events shown</span><strong>{data.rows.length}/{data.totalEvents}</strong><small>Latest {RECOVERY_EVENT_LIMIT} distinct observations across sampled locks</small></article>
    </div>
    <section><h2>Fixed-horizon evidence</h2><div className={s.stats}>{HORIZONS.map((h,i)=>{
      const points=data.rows.map(r=>r.checkpoints[i]), observed=points.filter(p=>p.status==="observed").length, missing=points.filter(p=>p.status==="missing").length, pending=points.length-observed-missing;
      return <article key={h.minutes}><span>{labels[i]} · +{h.grace}m window</span><strong>{observed}/{observed+missing}</strong><small>Observed / resolved · {missing} missing · {pending} pending</small></article>;
    })}</div><p>Returns are market-cap multiples relative to each recovery, not executable prices. Quotes must be observed and received within the checkpoint window and must not be quarantined. Missing data is not counted as a loss. Lifecycle events may be reconstructed after the fact; ordinal counts refer to retained, distinct events only.</p></section>
    <div className={s.tableWrap}><table><thead><tr><th>Token / current stage</th><th>Original lock</th><th>Recovery</th>{labels.map(l=><th key={l}>{l}</th>)}</tr></thead><tbody>{data.rows.map(r=><tr key={r.mint+r.at}>
      <td data-label="Token"><Link prefetch={false} href={"/tokens/"+encodeURIComponent(r.mint)}><TokenIdentity row={{...r,...identities.get(r.mint)}}/></Link><small>{r.stage||"Stage unavailable"}</small></td>
      <td data-label="Original lock">{money(r.entryMc)}<small>{stamp(r.lockedAt)} IST</small></td>
      <td data-label="Recovery">#{r.ordinal} · {money(r.mc)}<small>{stamp(r.at)} IST · {(r.mc/r.entryMc).toFixed(2)}× lock</small></td>
      {r.checkpoints.map((p,i)=><td key={p.minutes} data-label={labels[i]}><span className={p.multiple===null?s.muted:p.multiple>=1?s.up:s.down}>{p.multiple===null?p.status:p.multiple.toFixed(2)+"×"}</span>{p.observedAt&&p.receivedAt&&<small>Obs {stamp(p.observedAt)}<br/>Rec {stamp(p.receivedAt)} IST</small>}</td>)}
    </tr>)}</tbody></table>{!data.rows.length&&<p>No retained post-lock recovery observations in this sample.</p>}</div>
  </div></Shell>;
}
