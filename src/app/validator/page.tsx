import Link from "next/link";
import { Shell } from "@/components/ui/shell";
import { getDb } from "@/lib/db";
import { validationLog } from "@/lib/validator/read";
import styles from "./validator.module.css";
export const dynamic="force-dynamic";
export const preferredRegion="sin1";
export const metadata={title:"Keel · Validator"};
const stamp=(v:string|null|undefined)=>v?new Date(v).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"short"}):"Not observed";
const labels:Record<string,string>={pass:"Validated",partial:"Data gaps",failed:"Failed",stale:"Stale",cached:"Saved evidence",contract:"Contract only",observed:"Run observed",pending:"Pending",no_sample:"No sample",skipped:"Skipped"};
export default async function Validator({searchParams}:{searchParams:Promise<{run?:string;filter?:string}>}){
  const {run,filter}=await searchParams;
  const data=await validationLog(await getDb(),run).catch(()=>null);
  if(!data)return <Shell current="/validator"><h1>Keel Validator</h1><p>Validation log unavailable. Check the database and migration.</p></Shell>;
  const count=(statuses:string[])=>data.checks.filter(c=>statuses.includes(c.observation?.status??"")).length;
  const latest=data.runs[0],late=!latest||Date.now()-new Date(latest.started_at).getTime()>45*60000;
  const groups=[["All",data.checks.length],["Validated",count(["pass"])],["Data gaps",count(["partial"])],["Failed / stale",count(["failed","stale"])],["Limited / pending",data.checks.length-count(["pass","partial","failed","stale"])] ] as const;
  const matches=(s:string|undefined)=>filter==="Validated"?s==="pass":filter==="Data gaps"?s==="partial":filter==="Failed / stale"?s==="failed"||s==="stale":filter==="Limited / pending"?!["pass","partial","failed","stale"].includes(s??""):true;
  return <Shell current="/validator"><div className={styles.head}><div><h1>Keel Validator</h1><p>30-minute endpoint and data-quality audit · IST · 14-day retention</p></div><Link href="/api/validator" className={styles.link}>Validation API</Link></div>
    <div className={styles.banner} data-warning={late}><strong>{late?"Scheduler evidence overdue":"Latest scheduled observation"}</strong> · {stamp(latest?.started_at)} · {latest?.state??"Awaiting first run"}{latest?.state==="running"&&late?" (possibly interrupted)":""}</div>
    <div className={styles.metrics}>{groups.map(([name,n])=><Link key={name} href={"/validator?"+new URLSearchParams({...run?{run}:{},filter:name})} className={styles.tile} data-active={(filter??"All")===name}><span>{name}</span><strong>{n}</strong></Link>)}</div>
    <p className={styles.hint}>Read-only checks verify JSON and required fields; contract-only checks never execute writes or cron jobs. Saved evidence is not a fresh provider response. Optional paid safety probe: one token, at most once per UTC day, only if enabled on the server.</p>
    <div className={styles.table}><table><thead><tr><th>Endpoint</th><th>Result</th><th>HTTP / latency</th><th>Last observed (IST)</th><th>Last validated (IST)</th><th>Field findings</th></tr></thead><tbody>
    {data.checks.filter(c=>matches(c.observation?.status)).map(c=>{const o=c.observation;return <tr key={c.id}><td><strong>{c.id}</strong><small>{c.method} {c.route}</small><small>{c.mode}</small></td><td><span className={styles.badge} data-status={o?.status}>{labels[o?.status??""]??"Not checked"}</span></td><td>{o?.http_status??"No HTTP"}<small>{o?o.duration_ms+" ms":""}</small></td><td>{stamp(o?.observed_at)}{o?.source_at&&<small>Evidence: {stamp(o.source_at)}</small>}</td><td>{stamp(o?.last_pass)}</td><td>{o?<details><summary>{o.findings.total} findings · {o.findings.required} required</summary>{o.findings.note&&<p>{o.findings.note}</p>}<small>{Object.entries(o.findings.counts).map(([k,n])=>k+": "+n).join(" · ")}</small>{o.findings.examples.map((e,i)=><div key={i} className={styles.issue}>{e.path} — {e.kind}{e.required?" (required)":""}</div>)}{o.findings.truncated&&<small>Bounded sample; additional fields may exist.</small>}</details>:"Not yet observed"}</td></tr>})}
    </tbody></table></div>
    <h2>Run history</h2><div className={styles.history}>{data.runs.map(r=><Link key={r.id} href={"/validator?run="+r.id} data-active={data.run?.id===r.id}><strong>{stamp(r.started_at)}</strong><span>{r.state} · {r.checks} checks · {r.failed} failed/stale · {r.partial} gaps</span></Link>)}{!data.runs.length&&<p>No validation runs recorded yet.</p>}</div>
  </Shell>;
}
