import {CoverageSection} from "@/components/phase3/coverage";
import {coverageHours} from "@/lib/ui/coverage";
import {coverageSnapshot} from "@/lib/ui/coverage-cache";
import {getDb} from "@/lib/db";
import {loadHealth} from "@/lib/ui/phase3";
import {asDate} from "@/lib/db/rows";
import {Empty,Frame,Stamp} from "@/components/phase3/workspace";
export const dynamic="force-dynamic";
function DataAge({value,now}:{value:unknown;now:number}){const d=asDate(value);if(!d)return <span className="p3-tag watch">Unknown</span>;const minutes=Math.floor((now-d.getTime())/60000);return <><Stamp value={value}/> <span className="p3-tag watch">{minutes<0?"Clock error":minutes+"m ago"}</span></>}
export default async function System({searchParams}:{searchParams:Promise<{coverage?:string}>}){
 const hours=coverageHours((await searchParams).coverage),now=Date.now();
 const [h,coverage]=await Promise.all([getDb().then(db=>loadHealth(db,now)).catch(()=>null),coverageSnapshot(hours).catch(()=>null)]);
 return <Frame title="System health" eyebrow="Operations" description="Stored receipts only. No provider checks, secret values or write operations are performed by this page.">
 <p className="p3-muted">As of <Stamp value={now}/> · End-to-end health not evaluated.</p>
 {!h?<Empty>Database read failed. Status unknown.</Empty>:<>
 <section className="p3-grid">{([["Last raw event",h.data?.raw],["Last token capture",h.data?.token],["Last lock",h.data?.lock]] as const).map(([title,value])=><article className="p3-panel" key={title}><h2>{title}</h2><small>Last 24h</small><br/><DataAge value={value} now={now}/></article>)}</section>
 <section className="p3-panel"><h2>Pipeline receipts</h2><p className="p3-muted">Expected and stored routes. Completion alone does not prove success. No proof of active execution from start receipts. {h.runsCapped?"Additional route rows not shown.":""}</p>{h.runs.map(r=><div className="p3-row p3-divider" key={r.route}><span>{r.route}<br/><small>Started <Stamp value={r.started_at}/><br/>Finished <Stamp value={r.finished_at}/></small></span><span className={"p3-tag "+r.state.tone}>{r.state.text}</span></div>)}</section>
 <section className="p3-panel"><h2>Due queue · bounded 30-day sample</h2><p className="p3-muted">Due at or before snapshot. Future jobs excluded; jobs due before the 30-day window are unverified. Running status is not proof of active execution.</p>{([["Pending",h.pending],["Running",h.running]] as const).map(([title,sample])=><div key={title} className="p3-row p3-divider"><span>{title}<br/><small>Oldest due <Stamp value={sample?.oldest}/></small></span><strong>{sample===null?"Unknown":sample.capped?"≥100":sample.n}</strong></div>)}</section>
 <section className="p3-panel"><h2>Queue · created in last 24h</h2><p className="p3-muted">Creation cohort by stored status; not throughput or total backlog. {h.flowCapped?"Additional groups not shown.":""}</p>{h.queue===null?<Empty>Creation cohort unavailable.</Empty>:!h.queue.length?<Empty>No records in this cohort.</Empty>:h.queue.map(r=><div className="p3-row p3-divider" key={r.status+r.type}><span>{r.type} · {r.status}</span><strong>{r.n}</strong></div>)}</section>
 <section className="p3-panel"><h2>Provider receipts · last hour</h2><p className="p3-muted">Key validity unknown without separately authorized check; no receipt is not evidence of health. {h.providerCapped?"Additional providers not shown.":""}</p>{h.provider===null?<Empty>Provider receipts unavailable.</Empty>:!h.provider.length?<Empty>No receipts in this window; status unknown.</Empty>:h.provider.map(r=><div key={r.provider} className="p3-row p3-divider"><span>{r.provider}<br/><small>Last <Stamp value={r.latest}/></small></span><span className={"p3-tag "+(r.errors?"reject":"watch")}>{r.n} calls / {r.errors} errors / {r.unknown} transport / unknown</span></div>)}</section></>}
 <CoverageSection data={coverage} hours={hours} now={now}/>
 </Frame>
}
