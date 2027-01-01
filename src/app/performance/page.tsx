import {TokenIdentity} from "@/components/ui/token-identity";
import Link from "next/link";
import {getDb} from "@/lib/db";
import {loadOutcomes,summarizeOutcomes} from "@/lib/ui/phase3";
import {Empty,Frame,Stamp} from "@/components/phase3/workspace";
export const dynamic="force-dynamic";
export default async function Performance(){
 const asOf=Date.now(),rows=await getDb().then(db=>loadOutcomes(db,asOf)).catch(()=>null);
 const s=rows&&rows.length<=2000?summarizeOutcomes(rows):null;
 return <Frame title="Performance" eyebrow="Evidence" description="Historical observations, not executable trade returns. Cohort: preceding 30 days, at least 72 hours old; excludes any 72-hour window overlapping the 30 Dec 17:16–31 Dec 13:00 IST data gap. Recorded audit flags are excluded from the descriptive proportion.">
 {!s?<Empty>Performance cohort or audit flags unavailable, or bounded capacity exceeded. No rate claimed.</Empty>:<>
 <p className="p3-muted">Stored cohort as of <Stamp value={new Date(asOf).toISOString()}/>.</p>
 <div className="p3-grid">
  <article className="p3-panel"><h2>Observed 2× within 72h</h2><strong className="p3-big">{s.n? s.observed+"/"+s.n : "—"}</strong><p>Conservative observed proportion on locks without a recorded audit flag; not a win rate.{s.n<20?" Insufficient sample for a finding.":""}</p><small>95% Wilson CI {s.ci?s.ci.map(x=>(x*100).toFixed(1)+"%").join("–"):"Insufficient sample"}</small></article>
  <article className="p3-panel"><h2>Other / unresolved</h2><strong className="p3-big">{s.unknown}</strong><p>Within the included denominator; missing, late milestone or not confirmed. Not counted as losses.</p></article>
  <article className="p3-panel"><h2>Audit exclusions</h2><strong className="p3-big">{s.excludedAudit} / {s.cohortN}</strong><p>Recorded Phase 1 flags, matched to exact mint and lock timestamp. Removed from both numerator and denominator.</p><small>{s.excludedUnknown} additional rows excluded because flag state was unknown.</small></article>
 </div>
 <Empty>Validated win rate withheld pending Phase 5 fixed outcome definitions and validation. Absence of a recorded Phase 1 flag is not proof of audit clearance: flags cover a bounded audit window. No causal or predictive finding is asserted.</Empty>
 <section className="p3-panel"><h2>Latest included cohort members (up to 24)</h2>{rows!.filter(r=>r.audit_flagged===false).slice(0,24).map(r=><p key={r.mint}><Link prefetch={false} href={"/tokens/"+r.mint}><TokenIdentity row={r}/></Link> · <Stamp value={r.locked_at}/></p>)}{s.n===0&&<p>No included rows.</p>}</section>
 <section className="p3-panel"><h2>Flagged audit records (up to 24; up to 8 codes each)</h2><p className="p3-muted">Retained evidence flags, not rewritten outcomes or trade quality.</p>{rows!.filter(r=>r.audit_flagged===true).slice(0,24).map(r=><p key={r.mint}><Link prefetch={false} href={"/tokens/"+r.mint}><TokenIdentity row={r}/></Link> · <Stamp value={r.locked_at}/> · {r.audit_flag_codes??"Recorded audit flag"}</p>)}{s.excludedAudit===0&&<p>No flags recorded for these matched lock identities.</p>}</section>
 </>}
 <details className="p3-panel"><summary>Original research and review views (retained pending parity)</summary><p>{[["/review","Lock review"],["/pro-stats","PRO stats"],["/research/history","History"],["/research/buyer-quality","Buyer quality"],["/research/recoveries","Recoveries"],["/diamond/study","Diamond study"]].map(([href,title])=><span key={href}><Link prefetch={false} href={href}>{title}</Link> · </span>)}</p></details>
 </Frame>
}
