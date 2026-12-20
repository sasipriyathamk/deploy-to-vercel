import type { ResearchEvidence } from "@/lib/research/types";
import { istDateTime, usd } from "@/lib/ui/format";
const stamp=(at:string|null)=>at?istDateTime(Date.parse(at))+" IST":"Not observed";
export function ResearchEvidenceCard({row}:{row:ResearchEvidence}){
  return <section className="card pad" style={{overflowWrap:"anywhere"}}>
    <div className="sec-h"><h2>Research evidence</h2><span className="dim">{row.locked?"Lock cohort":"Non-locked watch"}</span></div>
    <p>Reference: {row.referenceSource} · {usd(row.referenceMc)} · confidence {row.referenceConfidence??"—"} · {stamp(row.referenceAt)}. Enrolled {stamp(row.enrolledAt)}.</p>
    <p>Latest market quote {usd(row.mc)} · {stamp(row.priceAt)} · research sampled high/low {usd(row.peak)} / {usd(row.low)}.</p>
    <p>Lock gate at last collection: {row.veto??"Not observed"}. This is not a historical decision reconstruction.</p>
    <p>FOMO: {row.theses??"—"} retained theses · {row.authors??"—"} known authors · provider total {row.total??"—"} · received {stamp(row.fomoAt)} · {row.status}. Last attempt {stamp(row.attemptAt)}.</p>
    <p>Latest thesis publication: {stamp(row.newestThesisAt)}. {row.note??"Waiting for collection."}</p>
    <p>Deepnets: {row.deepnetsStatus??"No saved review"} · review {stamp(row.deepnetsAt)} · {row.deepnetsReports} saved API reports · latest {stamp(row.deepnetsApiAt)}. Wallet supply {row.deepnetsWalletSupply??"—"}% · safe liquidity {row.deepnetsSafeLiquidity==null?"unreviewed":row.deepnetsSafeLiquidity?"yes":"no"}. Saved capture {row.deepnetsCaptureState??"not requested"} · {stamp(row.deepnetsCaptureAt)}. No new paid request.</p>
  </section>;
}
