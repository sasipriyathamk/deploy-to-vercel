import "../v1.css";
import Link from "next/link";
import {archiveBool} from "@/lib/ui/legacy-archive-csv";
import { getDb } from "@/lib/db/index";
import { listStrongArchivePage } from "@/lib/v1/strong-entries";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "sin1";

export const metadata = {
  title: "Pipzo V1 · Historical STRONG archive",
  description: "Recorded legacy engine labels and unvalidated historical stored outcome fields, not current signals.",
};

const NA = "N/A";
const ist = (ms: number | null) =>
  ms == null ? NA : new Date(ms + 5.5 * 3600_000).toISOString().replace("T", " ").slice(5, 16);
const usd = (v: number | null) =>
  v == null ? NA : v >= 1_000_000 ? "$" + (v / 1_000_000).toFixed(2) + "M" : v >= 1000 ? "$" + (v / 1000).toFixed(1) + "K" : "$" + v.toFixed(0);
const x = (v: number | null) => (v == null ? NA : v.toFixed(2) + "x");
const n1 = (v: number | null, suffix = "") => (v == null ? NA : (Math.round(v * 10) / 10).toString() + suffix);
const phaseLabel = (p: string | null) => (p ? p.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : NA);
const xTone = (v: number | null) => (v == null ? "v1-x-na" : v >= 2 ? "v1-x-up2" : v > 1 ? "v1-x-up" : v < 0.5 ? "v1-x-dead" : "v1-x-down");

export default async function StrongEntriesPage() {
  const page = await (async()=>{try{return await listStrongArchivePage(await getDb(),500);}catch{return null;}})();
  const rows = page?.entries ?? [];
  const dated = rows.filter((r) => r.outcomeUpdatedAt != null);
  const hitKnown = dated.filter((r) => r.hit2 != null);
  const diedKnown = dated.filter((r) => r.died != null);
  const hit2 = hitKnown.filter((r) => r.hit2===true).length;
  const died = diedKnown.filter((r) => r.died===true).length;

  return (
    <div className="v1-root">
      <div className="v1-wrap">
        <header className="v1-dhead">
          <div className="v1-dhead-row">
            <Link href="/v1" className="v1-back" aria-label="Back to V1 feed">
              <span aria-hidden="true">←</span> V1
            </Link>
            <div className="v1-dtitle">
              <h1>Historical STRONG archive</h1>
            </div>
            <a href="/api/v1/strong.csv" className="v1-btn" style={{ marginLeft: "auto" }}>Scalar CSV (max 5,000)</a>
          </div>
          <p className="v1-muted" style={{ margin: 0, lineHeight: 1.5 }}>
            Recorded legacy engine entries, not current recommendations or validated predictions. Old outcome fields can mix quote sources; they are preserved for audit, not verified returns. Undated outcomes are unknown. CSV omits raw snapshots; stored archive is unchanged.
          </p>
        </header>

        <p className="v1-muted" role="status">{page?`${rows.length} newest archive rows (limit ${page.scope.limit}${page.scope.capped?", older rows not shown":""}) · as of ${ist(page.scope.asOf)} IST. CSV is a separate capped newest-history sample.`:"Archive unavailable; counts and outcomes cannot be determined."}</p>
        <section className="v1-kpis" aria-label="STRONG entries summary" style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}>
          <div className="v1-kpi"><div className="v1-kpi-k">Rows shown</div><div className="v1-kpi-v">{page?rows.length:NA}</div></div>
          <div className="v1-kpi"><div className="v1-kpi-k">Legacy 2x flag</div><div className="v1-kpi-v">{page&&hitKnown.length?hit2:NA}</div><div className="v1-kpi-s">{hitKnown.length} flag values known</div></div>
          <div className="v1-kpi"><div className="v1-kpi-k">Legacy adverse flag</div><div className="v1-kpi-v">{page&&diedKnown.length?died:NA}</div><div className="v1-kpi-s">{diedKnown.length} flag values known</div></div>
          <div className="v1-kpi"><div className="v1-kpi-k">Undated outcomes</div><div className="v1-kpi-v">{page?rows.length-dated.length:NA}</div><div className="v1-kpi-s">Verified win rate withheld</div></div>
        </section>

        {!page ? (<div className="v1-empty"><div className="v1-empty-title">Archive unavailable</div></div>) : rows.length === 0 ? (
          <div className="v1-empty"><div className="v1-empty-title">No historical STRONG entries in the retained sample</div></div>
        ) : (
          <>
            <div className="v1-strong-cards">
              {rows.map((r) => (
                <Link key={r.id} href={"/v1/" + r.mint} className="v1-strong-card">
                  <div className="v1-strong-top">
                    <span className="v1-sym-row">
                      <span className="v1-sym">{r.symbol ?? r.mint.slice(0, 6)}</span>
                      <span className="v1-verdict v1-v-STRONG">Historical STRONG <span className="v1-score">{r.score ?? NA}</span></span>
                    </span>
                    <span className="v1-mults">
                      <span className={"v1-peak " + xTone(r.maxMultiple)}>{x(r.maxMultiple)}</span>
                      <span className="v1-peak-k">legacy peak</span>
                    </span>
                  </div>
                  <div className="v1-strong-grid">
                    <div className="v1-stat"><div className="v1-stat-k">Entry MC</div><div className="v1-stat-v">{usd(r.entryMcap)}</div></div>
                    <div className="v1-stat"><div className="v1-stat-k">Legacy last MC</div><div className="v1-stat-v">{usd(r.lastMcap)}</div></div>
                    <div className="v1-stat"><div className="v1-stat-k">True age</div><div className="v1-stat-v">{n1(r.trueAgeHours, "h")}</div></div>
                    <div className="v1-stat"><div className="v1-stat-k">Archived Conf</div><div className="v1-stat-v">{r.confidence ?? NA}</div></div>
                  </div>
                  <div className="v1-meta" style={{ padding: 0 }}>
                    <span className="v1-muted">{ist(r.strongAt)} IST · Legacy {phaseLabel(r.phase)}</span>
                    <span style={{ display: "inline-flex", gap: 6 }}>
                      {r.hit2 ? <span className="v1-tag">Legacy 2x flag</span> : null}
                      {r.died ? <span className="v1-tag">Legacy adverse flag</span> : null}
                    </span>
                  </div>
                </Link>
              ))}
            </div>

            <div className="v1-panel v1-table-wrap v1-desk-only">
              <table className="v1-table">
                <thead>
                  <tr>
                    {["STRONG at (IST)", "Token", "Archived score", "Entry MC", "True age", "Legacy run state", "Legs", "DD ATH", "Archived Conf", "Legacy Intel smart count", "KOL", "Holders", "Legacy selected labels", "Legacy max after", "Legacy 2x flag", "Legacy adverse flag", "Legacy last MC", "Outcome recorded (IST)"].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td>{ist(r.strongAt)}</td>
                      <td><Link href={"/v1/" + r.mint} className="v1-table-link">{r.symbol ?? r.mint.slice(0, 6)}</Link></td>
                      <td>{r.score ?? NA}</td>
                      <td>{usd(r.entryMcap)}</td>
                      <td>{n1(r.trueAgeHours, "h")}</td>
                      <td>{phaseLabel(r.phase)}</td>
                      <td>{r.legs ?? NA}</td>
                      <td>{n1(r.ddAth, "%")}</td>
                      <td>{r.confidence ?? NA}</td>
                      <td>{r.smart ?? NA}</td>
                      <td>{r.kol ?? NA}</td>
                      <td>{r.holders ?? NA}</td>
                      <td>{r.pushingWallets ?? NA}</td>
                      <td className={xTone(r.maxMultiple)}>{x(r.maxMultiple)}</td>
                      <td>{archiveBool(r.hit2)}</td>
                      <td>{archiveBool(r.died)}</td>
                      <td>{usd(r.lastMcap)}</td><td>{ist(r.outcomeUpdatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
