"use client";
import { useState } from "react";
import { istDateTime, short, usd } from "@/lib/ui/format";
import type { V01PublicAiCostEstimate } from "@/lib/v01/types";
import type { V1DevProfile, V1ThesisRead } from "@/lib/v1/types";

export function V1DetailActions({
  mint,
  initialThesis,
  initialDev,
  aiEstimate,
}: {
  mint: string;
  initialThesis: V1ThesisRead | null;
  initialDev: V1DevProfile;
  aiEstimate: V01PublicAiCostEstimate;
}) {
  const [thesis, setThesis] = useState<V1ThesisRead | null>(initialThesis);
  const [dev, setDev] = useState<V1DevProfile>(initialDev);
  const [busyThesis, setBusyThesis] = useState(false);
  const [busyDev, setBusyDev] = useState(false);
  const [passcode, setPasscode] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const runThesis = async () => {
    setBusyThesis(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/v1/tokens/${mint}/thesis`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-keel-passcode": passcode },
        body: JSON.stringify({ trigger: thesis ? "latest" : "manual" }),
      });
      const json = (await res.json()) as { ok?: boolean; thesis?: V1ThesisRead; error?: string };
      if (!res.ok || !json.thesis) {
        setMsg(json.error ?? "Failed to run thesis read");
      } else {
        setThesis(json.thesis);
        setMsg("Updated MC-independent thesis read.");
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Network error");
    } finally {
      setPasscode("");
      setBusyThesis(false);
    }
  };

  const refreshDev = async () => {
    setBusyDev(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/v1/tokens/${mint}`, { cache: "no-store" });
      if (res.ok) {
        const json = (await res.json()) as { dev?: V1DevProfile };
        if (json.dev) setDev(json.dev);
        setMsg("Reloaded saved age & dev intel; no new provider requests.");
      } else {
        setMsg("Refresh failed.");
      }
    } catch {
      setMsg("Network error refreshing dev intel.");
    } finally {
      setBusyDev(false);
    }
  };

  return (
    <>
      <div className="v1-layers-grid" style={{ marginTop: 12 }}>
        <div className="v1-panel" style={{ marginBottom: 0 }}>
          <div className="v1-section-head">
            <h2 style={{ margin: 0 }}>Dev History &amp; Holdings</h2>
            <button type="button" className="v1-btn" disabled={busyDev} onClick={() => void refreshDev()}>
              {busyDev ? "Refreshing…" : "Reload saved Intel"}
            </button>
          </div>
          <p style={{ margin: "8px 0 6px", fontWeight: 600 }}>{dev.summary}</p>
          <div className="v1-muted" style={{ display: "grid", gap: 4 }}>
            <div>Dev Wallet: {dev.devWallet ? short(dev.devWallet) : "Pending"}</div>
            <div>
              Total Launches: {dev.totalLaunches ?? "N/A"} {dev.serialLauncher ? "(Serial Launcher)" : ""}
            </div>
            <div>
              Prior Checked: {dev.priorChecked} · Died/Rugged: {dev.ruggedOrDead} · $100K+: {dev.reached100k} · $1M+: {dev.reached1m}
            </div>
            <div>
              Current Dev Hold:{" "}
              {dev.devHoldPct != null ? `${dev.devHoldPct.toFixed(1)}%${dev.devSoldOut ? " (Sold out)" : ""}` : "N/A"}
              {dev.launchpad ? ` · Launchpad: ${dev.launchpad}` : ""}
            </div>
          </div>
          {dev.priorTokens.length > 0 ? (
            <div className="v1-table-wrap" style={{ marginTop: 10 }}>
              <table className="v1-table">
                <thead>
                  <tr>
                    <th>Prior Mint</th>
                    <th>Peak/Cur MC</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {dev.priorTokens.slice(0, 8).map((p) => (
                    <tr key={p.mint}>
                      <td>{p.symbol ?? short(p.mint)}</td>
                      <td>{usd(p.peakMcapUsd ?? p.mcapUsd)}</td>
                      <td>{p.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>

        <div className="v1-panel" style={{ marginBottom: 0 }}>
          <div className="v1-section-head">
            <h2 style={{ margin: 0 }}>Stored qualitative thesis (manual research)</h2>
            <button
              type="button"
              className="v1-btn v1-btn-primary"
              disabled={busyThesis || !aiEstimate.enabled || !aiEstimate.usageAvailable || !passcode.trim()}
              onClick={() => void runThesis()}
            >
              {busyThesis ? "Running…" : thesis ? "Re-run Latest" : "Run Thesis Read"}
            </button>
          </div>
          <label>Write passcode <input type="password" autoComplete="off" value={passcode} onChange={e=>setPasscode(e.target.value)} /></label>
          <div className="v1-muted" style={{ marginTop: 6 }}>
            Qualitative · Unvalidated research, not engine verdict or price forecast · Shared V0.1 cap: {aiEstimate.todayCalls??"Unavailable"}/{aiEstimate.dailyCap} today (~{"$" + aiEstimate.estCostPerCallUsd}/call on {aiEstimate.model})
          </div>
          {thesis ? (
            <div style={{ marginTop: 10 }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginBottom: 8 }}>
                <span className="v1-muted">
                  Archived AI interpretation · Thesis {thesis.thesisScore ?? "N/A"}/100
                </span>
                {thesis.ceilingLabel ? (
                  <span style={{ fontWeight: 700, color: "#93c5fd" }}>
                    Speculative saved estimate (not validated): {thesis.ceilingLabel}
                  </span>
                ) : null}
                <span className="v1-muted">{istDateTime(thesis.createdAt)}</span>
              </div>
              <p style={{ margin: 0, fontSize: "0.86rem", lineHeight: 1.5, color: "#e2e8f0" }}>
                {thesis.reasoning}
              </p>
            </div>
          ) : (
            <p className="v1-muted" style={{ marginTop: 10 }}>
              No saved qualitative thesis. Manual research is optional; its output is not a validated market prediction.
            </p>
          )}
        </div>
      </div>
      {msg ? <p className="v1-muted" style={{ marginTop: 0, marginBottom: 14 }}>{msg}</p> : null}
    </>
  );
}

export function V1CopyMint({ mint }: { mint: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="v1-chip-btn"
      aria-label="Copy mint address"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(mint);
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        } catch {
          /* clipboard unavailable */
        }
      }}
    >
      <span className="v1-mono">{short(mint)}</span>
      <span className="v1-chip-btn-act">{done ? "Copied" : "Copy"}</span>
    </button>
  );
}
