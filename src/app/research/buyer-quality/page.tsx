import {readTokenIdentities} from "@/lib/ui/token-identity";
import {TokenIdentity} from "@/components/ui/token-identity";
import { AutoRefresh } from "@/components/ui/auto-refresh";
import { Stat } from "@/components/ui/bits";
import Link from "next/link";
import { studyCoverage } from "@/lib/buyer-quality/coverage";
import { readProspective } from "@/lib/buyer-quality/prospective-worker";
import { getDb } from "@/lib/db";
import { qualityMinutes } from "@/lib/buyer-quality/study";
import { Shell } from "@/components/ui/shell";

export const dynamic = "force-dynamic";
export default async function Study({searchParams}: {
  searchParams: Promise<{cohort?: string}>;
}) {
  const original = (await searchParams).cohort === "original";
  const db=await getDb();
  const rows = await studyCoverage(db,original);
  const prospective=original?null:await readProspective(db).catch(()=>null);
  const identities=await readTokenIdentities([...rows,...(prospective?.rows??[])].map(r=>r.mint));
  const scored = rows.filter((r) => r.score != null);
  return (
    <Shell current="quality"><AutoRefresh seconds={60}/>
      <section className="study">
        <h1>Buyer Quality</h1>
        <p>
          {original ? "Original 200-lock study · $5K–$600K" : "Latest 200 new first locks · $11K–$600K"} · Checked every 10 minutes
          {" · "}<Link prefetch={false} href={original ? "/research/buyer-quality" : "/research/buyer-quality?cohort=original"}>
            {original ? "View rolling coverage" : "View original study"}
          </Link>
          {" · "}<Link href="/research/buyer-quality/collection">Research collection</Link>
        </p>
        {!original && <div className="card" style={{padding:16,margin:"12px 0"}}>
          <h2>Prospective Buyer Quality · v4</h2>
          {prospective?.stats ? <>
            <p>First locks since {new Date(prospective.stats.start).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"})} IST. Historical studies below are unchanged.</p>
            <div className="stats">
              <Stat label="Frozen / eligible" value={`${prospective.stats.enrolled} / ${prospective.stats.eligible}`}/>
              <Stat label="Strict pre-lock numeric" value={`${prospective.stats.strict_numeric} / ${prospective.stats.eligible}`}/>
              <Stat label="First 24h numeric / eligible" value={`${prospective.stats.numeric_24h} / ${prospective.stats.eligible_24h}`}/>
              <Stat label="Complete / 60" value={prospective.stats.complete}/>
              <Stat label="Partial (known factors)" value={prospective.stats.partial}/>
              <Stat label="At-lock only (not pre-lock)" value={prospective.stats.at_lock}/>
              <Stat label="Missing" value={prospective.stats.missing}/>
            </div>
            <p>Target: &gt;85% strict pre-lock numeric coverage. Partial points use the observed-factor denominator, not 60. At-lock observations never count toward pre-lock coverage.</p>
            {prospective.rows.map(({mint,symbol,snapshot:s})=><Link prefetch={false} key={mint} href={"/tokens/"+encodeURIComponent(mint)} className="study-row">
              <b><TokenIdentity row={{mint,symbol,...identities.get(mint)}}/></b>
              <span>{s.score!=null?`${s.score}/60`:s.partialScore!=null?`${s.partialScore}/${s.partialMax} partial`:s.atLock?.partialScore!=null?`${s.atLock.partialScore}/${s.atLock.partialMax} at-lock only`:"Missing"}</span>
              <span>{s.bqTiming} · {s.bqSourcesCount}/3 receipt streams</span>
              <span>{s.bqMissReason??s.bqCompleteness}</span>
            </Link>)}
          </>:<p>Prospective cohort not yet available. No historical scores are being imputed.</p>}
        </div>}
        <div className="stats">
          {[
            [rows.length + " / 200", "Enrolled"],
            [scored.length, "Complete scores"],
            [
              scored.filter((r) => Number(r.score) >= 40).length,
              "Scored 40+ / 60",
            ],
          ].map(([n, label]) => (
            <Stat key={label} value={n} label={String(label)} />
          ))}
        </div>
        <p>Entry scores stay frozen. Follow-ups use a new rank received by each checkpoint and a baseline from 25–35 minutes earlier. Missing readings are left unscored.</p>
        <div className="stats">
          {qualityMinutes.map((minutes,i)=>{
            const due = rows.filter(r=>r.checkpoints[i].status !== "Pending");
            const complete = due.filter(r=>r.checkpoints[i].score != null);
            return <Stat key={minutes} label={`+${minutes}m complete / due`} value={`${complete.length} / ${due.length}`} />;
          })}
        </div>
        {!rows.length && (
          <p>
            Waiting for new eligible locks. Earlier tokens are excluded from
            this study.
          </p>
        )}
        <div className="card">
          {rows.map((r) => (
            <Link
              prefetch={false}
              key={r.mint}
              href={"/tokens/" + encodeURIComponent(r.mint)}
              className="study-row"
            >
              <span style={{ flex: "1 1 170px", overflowWrap: "anywhere" }}>
                <b><TokenIdentity row={{...r,...identities.get(r.mint)}}/></b>
                <br />
                {r.mint.slice(0, 6)}…{r.mint.slice(-6)}
              </span>
              <span>
                {new Date(r.at).toLocaleString("en-IN", {
                  timeZone: "Asia/Kolkata",
                })}{" "}
                IST
              </span>
              <span>Entry ${Math.round(r.mc).toLocaleString("en-US")}</span>
              <span>Momentum {r.momentum ?? "—"}</span>
              <strong
                style={{
                  color:
                    r.score != null && r.score >= 40 ? "#16b981" : "inherit",
                }}
              >
                {r.score == null ? r.gap : r.score + " / 60"}
              </strong>
              <span style={{gridColumn:"1 / -1", display:"flex", gap:"8px 18px", flexWrap:"wrap"}}>
                {r.checkpoints.map(c=><span key={c.minutes} style={{overflowWrap:"anywhere"}}>
                  +{c.minutes}m <b>{c.score != null ? c.score + "/60" : c.status}</b>
                </span>)}
              </span>
            </Link>
          ))}
        </div>
        <p>
          Incomplete means evidence was missing or stale at lock. Open a token
          to see its latest score.
        </p>
      </section>
    </Shell>
  );
}

