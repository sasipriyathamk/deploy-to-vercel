import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { getDb } from "@/lib/db/index";
import { GROUP_LABEL, SOURCE_LABEL, type GroupId, type SourceId } from "@/lib/capture/fields";
import { loadCoverage } from "@/lib/capture/read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Data coverage" };

const KIND: Record<string, string> = { discovery: "Discovery", lock: "Conf80 lock", f15: "+15m", f60: "+1h", f360: "+6h", trigger: "Trigger", manual: "Refresh" };

function pct(n: number, d: number): string {
  return d > 0 ? `${((n / d) * 100).toFixed(0)}%` : "—";
}

export default async function CoveragePage({ searchParams }: { searchParams: Promise<{ h?: string }> }) {
  const { h } = await searchParams;
  const hours = Math.max(1, Math.min(168, Number(h) || 24));
  const db = await getDb();
  let report: Awaited<ReturnType<typeof loadCoverage>> | null = null;
  try {
    report = await loadCoverage(db, hours);
  } catch {
    report = null;
  }
  return (
    <div className="k-page k-cov-page">
      <header className="k-head">
        <div>
          <div className="k-brand"><Link href="/">Keel</Link></div>
          <h1>Data coverage</h1>
          <p className="k-sub">Did every planned field land? Last {hours}h · <a className="k-link" href="/coverage?h=1">1h</a> · <a className="k-link" href="/coverage?h=24">24h</a> · <a className="k-link" href="/coverage?h=168">7d</a></p>
        </div>
        <AppNav current="coverage" />
      </header>
      {!report ? (
        <p className="k-dim">Capture tables are not ready yet.</p>
      ) : (
        <section className="k-life-panel">
          <h2>Snapshots</h2>
          <div className="k-cap-scroll">
            <table className="k-cap-table">
              <thead><tr><th>Kind</th><th>Count</th><th>Avg landed</th><th>Done</th><th>Partial</th><th>Retrying</th><th>Queued</th></tr></thead>
              <tbody>
                {report.snapshots.map((s) => (
                  <tr key={s.kind}><td>{KIND[s.kind] ?? s.kind}</td><td>{s.count}</td><td>{s.avgLandedPct == null ? "—" : `${s.avgLandedPct}%`}</td><td>{s.done}</td><td>{s.partial}</td><td>{s.retrying}</td><td>{s.pending}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="k-dim">Retry / work queue now: {report.retryQueue}. Helius once-traces: {report.once.map((o) => `${o.status} ${o.count}${o.avgCalls ? ` (~${o.avgCalls} calls)` : ""}`).join(" · ") || "none"}</p>

          <h2>By source</h2>
          <div className="k-cap-scroll">
            <table className="k-cap-table">
              <thead><tr><th>Source</th><th>Pulls</th><th>OK</th><th>Errors</th><th>Landing</th><th>Avg latency</th><th>Top error reasons</th></tr></thead>
              <tbody>
                {report.sources.map((s) => (
                  <tr key={s.source}>
                    <td>{SOURCE_LABEL[s.source as SourceId] ?? s.source}</td><td>{s.calls}</td><td>{s.ok}</td><td>{s.error}</td><td>{pct(s.ok, s.calls)}</td>
                    <td>{s.avgLatencyMs == null ? "—" : `${Math.round(s.avgLatencyMs)}ms`}</td>
                    <td className="k-cap-note">{s.reasons.join(" · ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2>By field</h2>
          <div className="k-cap-scroll">
            <table className="k-cap-table">
              <thead><tr><th>Group</th><th>Field</th><th>Snapshots</th><th>Landed</th><th>Missing</th><th>Source error</th><th>n/a</th></tr></thead>
              <tbody>
                {report.fields.map((f) => (
                  <tr key={f.key}>
                    <td className="k-dim">{GROUP_LABEL[f.group as GroupId]}</td><td>{f.label}</td><td>{f.total}</td>
                    <td><span className={`k-cap-st ${f.total && f.landed / Math.max(1, f.total - f.na) < 0.8 ? "missing" : "landed"}`}>{pct(f.landed, f.total - f.na)}</span></td>
                    <td>{f.missing || ""}</td><td>{f.errors || ""}</td><td>{f.na || ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="k-dim">Landed % excludes n/a fields. Values are never dropped for quality; disagreements between sources are kept on the token page.</p>
        </section>
      )}
    </div>
  );
}
