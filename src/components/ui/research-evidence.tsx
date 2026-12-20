import type { ResearchEvidence } from "@/lib/research/types";
import { istDateTime, usd } from "@/lib/ui/format";
const stamp=(at:string|null)=>at?istDateTime(Date.parse(at))+" IST":"Not observed";
export function ResearchEvidenceCard({row}:{row:ResearchEvidence}){
  const ai=row.ai, result=ai?.result;
  return <section className="card pad" style={{overflowWrap:"anywhere"}}>
    <div className="sec-h"><h2>Research evidence</h2><span className="dim">{row.locked?"Lock cohort":"Non-locked watch"}</span></div>
    <p>Reference: {row.referenceSource} · {usd(row.referenceMc)} · confidence {row.referenceConfidence??"—"} · {stamp(row.referenceAt)}. Enrolled {stamp(row.enrolledAt)}.</p>
    <p>Latest market quote {usd(row.mc)} · {stamp(row.priceAt)} · research sampled high/low {usd(row.peak)} / {usd(row.low)}.</p>
    <p>Lock gate at last collection: {row.veto??"Not observed"}. This is not a historical decision reconstruction.</p>
    <p>FOMO: {row.theses??"—"} retained theses · {row.authors??"—"} known authors · provider total {row.total??"—"} · received {stamp(row.fomoAt)} · {row.status}. Last attempt {stamp(row.attemptAt)}.</p>
    <p>Latest thesis publication: {stamp(row.newestThesisAt)}. {row.note??"Waiting for collection."}</p>
    <p>Deepnets: {row.deepnetsStatus??"No saved review"} · review {stamp(row.deepnetsAt)} · {row.deepnetsReports} saved API reports · latest {stamp(row.deepnetsApiAt)}. Wallet supply {row.deepnetsWalletSupply??"—"}% · safe liquidity {row.deepnetsSafeLiquidity==null?"unreviewed":row.deepnetsSafeLiquidity?"yes":"no"}. Saved capture {row.deepnetsCaptureState??"not requested"} · {stamp(row.deepnetsCaptureAt)}. No new paid request.</p>
    <div style={{marginTop:14,borderTop:"1px solid var(--border, #64748b55)",paddingTop:10}}>
      <div className="sec-h"><h3>AI qualitative notes</h3><span className="dim">Observation only · {ai?.status??"queued"}</span></div>
      {result?<><p><b>{result.classification.replaceAll("_"," ")}</b> · {result.summary}</p>
        <p><b>Narrative chronology:</b> {result.milestones}</p>
        {result.observations.length>0&&<ul>{result.observations.map((o,i)=><li key={i}>{o.text} <small className="dim">[{o.sources.join(", ")}]</small></li>)}</ul>}
        {result.gaps.length>0&&<p><b>Missing evidence:</b> {result.gaps.join(" · ")}</p>}
        <p><b>Next research check:</b> {result.nextCheck}</p>
        <p className="dim">Evidence collected {stamp(ai?.asOf??null)} · generated {stamp(ai?.generatedAt??null)} · {ai?.model??"Gateway"}{ai?.costUsd!=null?` · $${ai.costUsd.toFixed(5)}`:" · cost not reported"}</p>
      </>:<p className="dim">Waiting for hourly AI review; no conclusion yet.</p>}
      <p className="dim">Last attempt {stamp(ai?.attemptAt??null)}. Qualitative analysis excludes market cap and volume; does not change scores, locking or alerts.</p>
    </div>
  </section>;
}
