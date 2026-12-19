"use client";

import { useState } from "react";
import { DEEPNETS_ENDPOINTS, DEEPNETS_CACHE_MINUTES, DEEPNETS_DAILY_LIMIT, type DeepnetsApiReport, type DeepnetsEndpoint } from "@/lib/deepnets-api/types";
import { istDateTime } from "@/lib/ui/format";

// Show scalar values without assuming unverified provider response field names.
function scalarFields(value: unknown): [string, string][] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const result: [string, string][] = [];
  for (const [key, v] of Object.entries(value)) {
    if (typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 140)) {
      result.push([key.replace(/_/g, " "), String(v)]);
    } else if (Array.isArray(v)) result.push([key.replace(/_/g, " "), `${v.length} records`]);
  }
  return result.slice(0, 20);
}

export function DeepnetsApiPanel({ mint, initial, enabled }: { mint: string; initial: DeepnetsApiReport[]; enabled: boolean }) {
  const [reports, setReports] = useState(initial);
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState<DeepnetsEndpoint | null>(null);
  const [message, setMessage] = useState("");
  async function fetchReport(endpoint: DeepnetsEndpoint) {
    if (busy || !enabled) return;
    if (!window.confirm(`Fetch ${DEEPNETS_ENDPOINTS[endpoint]}? Up to 0.01 USDC will be charged to Keel's dedicated payment wallet.`)) return;
    setBusy(endpoint);
    setMessage("");
    try {
      const code = passcode.trim() || sessionStorage.getItem("keel_write_passcode") || "";
      const response = await fetch(`/api/deepnets-api?mint=${encodeURIComponent(mint)}&endpoint=${encodeURIComponent(endpoint)}`, {
        method: "POST", headers: { "x-keel-passcode": code },
      });
      const data = await response.json();
      if (!response.ok || !data.report) {
        if (response.status === 401) sessionStorage.removeItem("keel_write_passcode");
        setMessage(data.error ?? "Deepnets request failed.");
        return;
      }
      if (code) sessionStorage.setItem("keel_write_passcode", code);
      setPasscode("");
      setReports(old => [...old.filter(r => r.endpoint !== endpoint), data.report]);
      setMessage(data.cached ? "Loaded saved report; no new provider request." : "Research saved.");
    } catch {
      setMessage("Request failed. Check saved results or payment wallet before retrying.");
    } finally {
      setBusy(null);
    }
  }
  return <section className="card pad" id="deepnets-api">
    <div className="sec-h"><h2>Deepnets API research</h2><a className="dim" href="https://deepnets.ai/api-docs" target="_blank" rel="noreferrer">Provider docs ↗</a></div>
    <p className="dim">Manual, 0.01 USDC per new report. Cached for {DEEPNETS_CACHE_MINUTES} minutes; maximum {DEEPNETS_DAILY_LIMIT} attempted calls per 24 hours. Separate from locked confidence and manual evidence.</p>
    {enabled ? <label className="dim">Keel write passcode <input type="password" value={passcode} onChange={e => setPasscode(e.target.value)} autoComplete="current-password" placeholder="If not already saved" /></label> : <p className="dim">Paid fetches disabled until a dedicated USDC wallet is configured.</p>}
    <div className="two" style={{ marginTop: 12 }}>
      {(Object.entries(DEEPNETS_ENDPOINTS) as [DeepnetsEndpoint, string][]).map(([endpoint, name]) => {
        const report = reports.find(r => r.endpoint === endpoint);
        const fields = scalarFields(report?.payload);
        return <div className="card pad" key={endpoint} style={{ minWidth: 0 }}>
          <div className="sec-h"><h3>{name}</h3><button type="button" className="chip" disabled={!enabled || busy !== null} onClick={() => fetchReport(endpoint)}>{busy === endpoint ? "Fetching…" : report ? "Refresh · $0.01 max" : "Fetch · $0.01"}</button></div>
          {report ? <>
            <p className="dim">Retrieved {istDateTime(Date.parse(report.fetchedAt))} IST (not necessarily analysis time)</p>
            {fields.length > 0 && <dl className="kv">{fields.map(([key,value]) => <div key={key} style={{display:"contents"}}><dt>{key}</dt><dd style={{overflowWrap:"anywhere"}}>{value}</dd></div>)}</dl>}
            <details><summary>Raw provider response</summary><pre style={{maxHeight:320,overflow:"auto",whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{JSON.stringify(report.payload, null, 2)}</pre></details>
          </> : <p className="dim">No saved API report.</p>}
        </div>;
      })}
    </div>
    {message && <p role="status" className="dim">{message}</p>}
  </section>;
}
