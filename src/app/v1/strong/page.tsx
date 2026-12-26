import "../v1.css";
import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { listStrongEntries } from "@/lib/v1/strong-entries";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "sin1";

export const metadata = {
  title: "Pipzo V1 · STRONG entries",
  description: "Snapshot saved the first time each token was rated STRONG by the Pipzo V1 combined read.",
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
  const db = await getDb();
  const rows = await listStrongEntries(db, 500);
  const resolved = rows.filter((r) => r.maxMultiple != null);
  const hit2 = resolved.filter((r) => r.hit2).length;
  const died = resolved.filter((r) => r.died).length;

  return (
    <div className="v1-root">
      <div className="v1-wrap">
        <header className="v1-dhead">
          <div className="v1-dhead-row">
            <Link href="/v1" className="v1-back" aria-label="Back to V1 feed">
              <span aria-hidden="true">←</span> V1
            </Link>
            <div className="v1-dtitle">
              <h1>STRONG entries</h1>
            </div>
            <a href="/api/v1/strong.csv" className="v1-btn" style={{ marginLeft: "auto" }}>CSV</a>
          </div>
          <p className="v1-muted" style={{ margin: 0, lineHeight: 1.5 }}>
            One row per token, saved the first time the V1 combined read rated it STRONG. Checked every minute by the
            Pipzo cron. Outcomes update after entry. Probabilities only, not financial advice.
          </p>
        </header>

        <section className="v1-kpis" aria-label="STRONG entries summary" style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}>
          <div className="v1-kpi"><div className="v1-kpi-k">Entries</div><div className="v1-kpi-v">{rows.length}</div></div>
          <div className="v1-kpi"><div className="v1-kpi-k">Hit 2x</div><div className="v1-kpi-v v1-x-up2">{hit2}</div><div className="v1-kpi-s">of {resolved.length} tracked</div></div>
          <div className="v1-kpi"><div className="v1-kpi-k">Died</div><div className="v1-kpi-v v1-x-dead">{died}</div><div className="v1-kpi-s">of {resolved.length} tracked</div></div>
          <div className="v1-kpi"><div className="v1-kpi-k">2x rate</div><div className="v1-kpi-v">{resolved.length ? Math.round((hit2 / resolved.length) * 100) + "%" : NA}</div><div className="v1-kpi-s">peak after entry</div></div>
        </section>

        {rows.length === 0 ? (
          <div className="v1-empty"><div className="v1-empty-title">No STRONG entries saved yet</div></div>
        ) : (
          <>
            <div className="v1-strong-cards">
              {rows.map((r) => (
                <Link key={r.id} href={"/v1/" + r.mint} className="v1-strong-card">
                  <div className="v1-strong-top">
                    <span className="v1-sym-row">
                      <span className="v1-sym">{r.symbol ?? r.mint.slice(0, 6)}</span>
                      <span className="v1-verdict v1-v-STRONG">STRONG <span className="v1-score">{r.score ?? NA}</span></span>
                    </span>
                    <span className="v1-mults">
                      <span className={"v1-peak " + xTone(r.maxMultiple)}>{x(r.maxMultiple)}</span>
                      <span className="v1-peak-k">peak</span>
                    </span>
                  </div>
                  <div className="v1-strong-grid">
                    <div className="v1-stat"><div className="v1-stat-k">Entry MC</div><div className="v1-stat-v">{usd(r.entryMcap)}</div></div>
                    <div className="v1-stat"><div className="v1-stat-k">Last MC</div><div className="v1-stat-v">{usd(r.lastMcap)}</div></div>
                    <div className="v1-stat"><div className="v1-stat-k">True age</div><div className="v1-stat-v">{n1(r.trueAgeHours, "h")}</div></div>
                    <div className="v1-stat"><div className="v1-stat-k">Conf</div><div className="v1-stat-v">{r.confidence ?? NA}</div></div>
                  </div>
                  <div className="v1-meta" style={{ padding: 0 }}>
                    <span className="v1-muted">{ist(r.strongAt)} IST · {phaseLabel(r.phase)}</span>
                    <span style={{ display: "inline-flex", gap: 6 }}>
                      {r.hit2 ? <span className="v1-tag">2x hit</span> : null}
                      {r.died ? <span className="v1-tag v1-tag-dead">Died</span> : null}
                    </span>
                  </div>
                </Link>
              ))}
            </div>

            <div className="v1-panel v1-table-wrap v1-desk-only">
              <table className="v1-table">
                <thead>
                  <tr>
                    {["STRONG at (IST)", "Token", "Score", "Entry MC", "True age", "Run state", "Legs", "DD ATH", "Conf", "Smart", "KOL", "Holders", "Wallets", "Max after", "2x", "Died", "Last MC"].map((h) => (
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
                      <td>{r.hit2 ? "yes" : "no"}</td>
                      <td>{r.died ? "yes" : "no"}</td>
                      <td>{usd(r.lastMcap)}</td>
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
