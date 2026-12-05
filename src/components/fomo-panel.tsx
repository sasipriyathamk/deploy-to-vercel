"use client";

import { useEffect, useState } from "react";
import { compactUsd, fmtAge, fmtTime } from "@/lib/format";
import type { FomoPanel as Panel, ThesisView } from "@/lib/fomo/panel";

const SOURCE_NAME: Record<string, string> = { fomo: "FOMO (live session)", pumpfomo: "pumpfomo.com API", fomoapi: "fomoapi.io API" };
const REASON: Record<string, string> = {
  missing_env: "no FOMO session configured", auth: "session refresh failed", unauthorized: "FOMO rejected the session", rate_limited: "rate limited",
  blocked: "blocked by FOMO", http_error: "FOMO error", timeout: "timed out", bad_json: "bad response", budget: "fallback credit budget used up", unsupported: "not offered by this source",
};

function Theses({ items, empty }: { items: ThesisView[]; empty: string }) {
  if (!items.length) return <p className="k-dim">{empty}</p>;
  return (
    <ul className="k-fomo-list">
      {items.map((t) => (
        <li key={t.id || t.at + t.handle}>
          <div className="k-fomo-meta">
            <b>@{t.handle}</b>
            {t.rel ? <span className={`k-tag ${t.rel === "before" ? "warn" : ""}`}>{t.rel === "before" ? "before lock" : "after lock"}</span> : null}
            {t.isDev ? <span className="k-tag">dev</span> : null}
            <span className="k-dim">{fmtTime(t.at)}</span>
          </div>
          <p className="k-thesis">{t.text || "(no text)"}</p>
          <div className="k-dim k-fomo-nums">
            mcap {compactUsd(t.mcap)} · {t.likes} likes · position {compactUsd(t.sizeUsd)}{t.closed ? " (closed)" : ""} · PnL {t.pnlUsd >= 0 ? "+" : ""}{compactUsd(t.pnlUsd)}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** FOMO crowd panel for the token page. Loaded after the page, so a slow or down FOMO never blocks or breaks the page. */
export function FomoPanel({ mint }: { mint: string }) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch(`/api/fomo/${mint}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<Panel>) : Promise.reject(new Error("bad status"))))
      .then((p) => alive && setPanel(p))
      .catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, [mint]);

  if (!panel && !failed) return <section className="k-life-panel"><h2>FOMO</h2><p className="k-dim">Loading FOMO theses and tape…</p></section>;
  if (failed || !panel || panel.status === "unavailable" || (panel as { error?: string }).error) {
    return (
      <section className="k-life-panel">
        <h2>FOMO</h2>
        <p className="k-dim">FOMO unavailable right now. The rest of this page is unaffected.{panel?.failures ? ` (${Object.values(panel.failures).map((f) => REASON[f] ?? f).filter((v, i, a) => a.indexOf(v) === i).join(", ")})` : ""}</p>
      </section>
    );
  }
  if (panel.status === "not_eligible") return null;
  const lockLabel = panel.anchor.kind === "intel" ? "Intel entry" : "lock";
  const t = panel.tape;
  const h = panel.holders;
  return (
    <section className="k-life-panel k-fomo">
      <h2>FOMO <span className="k-dim">· crowd view, display only{panel.stale ? " · stale copy" : ""}</span></h2>
      <dl className="k-grid">
        <div><dt>Total theses</dt><dd>{panel.totalTheses == null ? "—" : panel.totalTheses.toLocaleString("en-US")}</dd></div>
        <div><dt>{lockLabel === "lock" ? "Lock" : "Intel entry"} (IST)</dt><dd>{panel.anchor.at ? fmtTime(new Date(panel.anchor.at).toISOString()) : "—"}</dd></div>
        <div><dt>FOMO tape (last {t?.fetched ?? 0} swaps)</dt><dd>{t ? `buy ${compactUsd(t.buyUsd)} · sell ${compactUsd(t.sellUsd)} · net ${t.buyUsd - t.sellUsd >= 0 ? "+" : ""}${compactUsd(t.buyUsd - t.sellUsd)}` : "—"}</dd></div>
        <div><dt>FOMO holders</dt><dd>{h ? `${h.total ?? "—"} · top-10 hold ${compactUsd(h.top10Usd)}${h.top10PctOfMcap != null ? ` (${h.top10PctOfMcap.toFixed(1)}% of mcap)` : ""}` : "—"}</dd></div>
        <div><dt>Dev holdings on FOMO</dt><dd>{panel.devs == null ? "—" : panel.devs === 0 ? "none" : `${panel.devs} dev holder${panel.devs === 1 ? "" : "s"}`}</dd></div>
      </dl>

      {panel.anchor.at ? (
        <>
          <h3>Theses around the {lockLabel} (−30m to +2h, IST)</h3>
          {panel.window ? (
            <>
              <p className="k-dim">{panel.window.fetched} fetched{panel.window.capped ? ", more exist (list shows the first 60 by time)" : ""}. “Before lock” = posted at or before {lockLabel}.</p>
              <Theses items={panel.window.items} empty="No theses in this window." />
            </>
          ) : <p className="k-dim">Window unavailable ({REASON[panel.failures.window] ?? "no data"}).</p>}
        </>
      ) : null}

      <h3>Newest theses</h3>
      {panel.failures.newest ? <p className="k-dim">Unavailable ({REASON[panel.failures.newest] ?? panel.failures.newest}).</p> : <Theses items={panel.newest.slice(0, 10)} empty="No theses yet." />}

      <h3>FOMO buy / sell tape</h3>
      {t && t.items.length ? (
        <ul className="k-fomo-tape">
          {t.items.map((x) => (
            <li key={x.id || x.at + x.handle}>
              <span className={x.side === "buy" ? "pos" : "neg"}>{x.side}</span> {compactUsd(x.usd)} · @{x.handle} · mcap {compactUsd(x.mcap)} · <span className="k-dim">{fmtTime(x.at)} ({fmtAge(x.at)} ago)</span>
            </li>
          ))}
        </ul>
      ) : <p className="k-dim">{panel.failures.tape ? `Unavailable (${REASON[panel.failures.tape] ?? panel.failures.tape}).` : "No FOMO-user swaps seen."}</p>}

      <h3>Top FOMO holders</h3>
      {h && h.top.length ? (
        <table className="k-cap-table">
          <thead><tr><th>Holder</th><th>Value</th><th>PnL</th><th>Cost basis</th></tr></thead>
          <tbody>{h.top.map((x, i) => <tr key={`${x.handle}-${i}`}><td>@{x.handle}{x.isDev ? " (dev)" : ""}</td><td>{compactUsd(x.valueUsd)}</td><td className={x.pnlUsd >= 0 ? "pos" : "neg"}>{compactUsd(x.pnlUsd)}</td><td>{compactUsd(x.costBasisUsd)}</td></tr>)}</tbody>
        </table>
      ) : <p className="k-dim">{panel.failures.holders ? `Unavailable (${REASON[panel.failures.holders] ?? panel.failures.holders}).` : "No FOMO holders."}</p>}

      <p className="k-dim k-fomo-foot">
        Source: {panel.sources.length ? panel.sources.map((s) => SOURCE_NAME[s] ?? s).join(" + ") : "none"} · fetched {fmtTime(new Date(panel.fetchedAt).toISOString())} · cached ~10 min · unofficial data, not used in confidence or alerts.
        {Object.keys(panel.failures).filter((k) => panel.failures[k] !== "unsupported").length ? " Some sections failed." : ""}
      </p>
    </section>
  );
}
