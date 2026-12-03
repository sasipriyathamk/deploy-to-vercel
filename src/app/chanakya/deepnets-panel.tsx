"use client";

import { useEffect, useState } from "react";

type Research = {
  verdict: string | null; holders: string | null; topHolder: string | null; top10: string | null;
  topNetwork: string | null; analysisAge: string | null; safetyNotes: string[];
  sentiment: string | null; liquidity: string | null;
};
type Report = { state: string; capturedAt: string | null; research: Research | null; canRefresh: boolean };

async function loadReport(mint: string, method: "GET" | "POST", signal?: AbortSignal): Promise<Report> {
  const response = await fetch(`/api/chanakya/deepnets?mint=${encodeURIComponent(mint)}`, { method, signal, cache: "no-store" });
  if (!response.ok) throw new Error("Deepnets research could not be loaded.");
  return response.json();
}

export default function DeepnetsPanel({ mint }: { mint: string }) {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const read = () => loadReport(mint, "GET", controller.signal)
      .then(value => { if (!controller.signal.aborted) { setReport(value); setError(false); } })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    void read();
    const poll = window.setInterval(read, 30_000);
    return () => { controller.abort(); window.clearInterval(poll); };
  }, [mint]);

  async function refresh() {
    setBusy(true);
    setError(false);
    try {
      setReport(await loadReport(mint, "POST"));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  const data = report?.research;
  const metrics = data ? [
    ["Safety verdict", data.verdict], ["Holders", data.holders], ["Top holder", data.topHolder],
    ["Top 10 holders", data.top10], ["Top network", data.topNetwork], ["Social sentiment", data.sentiment],
  ].filter(([, value]) => value !== null) : [];

  return <section className="ck-panel ck-deepnets" aria-labelledby="ck-deepnets-title">
    <div className="ck-section-title">
      <h2 id="ck-deepnets-title">Deepnets research</h2>
      <a className="ck-gmgn" href={`https://deepnets.ai/token/${encodeURIComponent(mint)}`} target="_blank" rel="noopener noreferrer">Open source ↗</a>
    </div>
    {error && <p role="alert">Could not load Chanakya’s saved research.</p>}
    {!report && !error && <p role="status">Loading saved research…</p>}
    {(busy || report?.state === "collecting") && <p role="status">Reading the public Deepnets page…</p>}
    {report?.state === "pending" && !busy && <p>No public research has been collected yet.</p>}
    {report?.state === "unavailable" && !busy && <p>{data ? "The last capture was unavailable. Showing the last successful capture." : "Chanakya could not capture the public page. You can retry after two minutes or open the source directly."}</p>}
    {data && <>
      <dl className="ck-detail-grid">{metrics.map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>,
      )}</dl>
      {data.liquidity && <p>{data.liquidity}</p>}
      {data.safetyNotes.length > 0 && <ul>{data.safetyNotes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
      <p className="ck-foot">
        {report?.capturedAt && <>Captured {new Date(report.capturedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST.</>}
        {data.analysisAge && <> At capture, Deepnets reported the analysis was {data.analysisAge}.</>}
      </p>
    </>}
    {report?.canRefresh && <button className="ck-gmgn" type="button" disabled={busy} onClick={refresh}>{busy ? "Reading…" : "Read public page"}</button>}
  </section>;
}
