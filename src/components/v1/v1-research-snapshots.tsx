"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ResearchSnapshotView } from "@/lib/v1/research-snapshots";

const ist = (ms: number | null) =>
  ms == null ? "N/A" : new Date(ms + 5.5 * 3600_000).toISOString().replace("T", " ").slice(5, 16) + " IST";
const usd = (v: number | null) => (v == null ? "N/A" : v >= 1000 ? "$" + (v / 1000).toFixed(1) + "K" : "$" + v.toFixed(0));

function Status({ v }: { v: string | null | undefined }) {
  return <span className="v1-status">{v ?? "N/A"}</span>;
}

function SnapshotCard({ title, s }: { title: string; s: ResearchSnapshotView }) {
  const ai = s.aiVerdict;
  return (
    <div className="v1-snap">
      <h3>{title}</h3>
      <div className="v1-muted" style={{ marginBottom: 8 }}>
        {ist(s.capturedAt)} · {s.trigger} · MC {usd(s.mcap)}
      </div>
      <p>
        <b>Stored qualitative AI interpretation (unvalidated):</b>{" "}
        {ai ? (
          [ai.verdict, ai.thesisScore != null ? "thesis " + ai.thesisScore + "/100" : null, ai.ceilingLabel ? "ceiling " + ai.ceilingLabel : null].filter(Boolean).join(" · ")
        ) : (
          <>none <Status v={s.aiStatus} /></>
        )}
      </p>
      {ai?.reasoning ? <p style={{ fontSize: 13, color: "#cbd5e1" }}>{ai.reasoning.slice(0, 500)}</p> : null}
      <p>
        <b>FOMO:</b> reported {s.fomoCount ?? "unknown"} · retained {s.fomoClaims.length} claims <Status v={s.fomoStatus} />
      </p>
      {s.fomoClaims.length ? (
        <ul>
          {s.fomoClaims.slice(0, 4).map((c, i) => (
            <li key={i}>@{(c.handle ?? "?")}: {(c.text ?? "").slice(0, 160)}</li>
          ))}
        </ul>
      ) : null}
      <p>
        <b>Social retained:</b> {s.socialPosts.length} posts, heat {s.socialHeat ?? "N/A"} <Status v={s.socialStatus} />
      </p>
      {s.socialSummary ? <p style={{ fontSize: 13, color: "#cbd5e1" }}>{s.socialSummary.slice(0, 400)}</p> : null}
      <p>
        <b>PumpFOMO retained:</b> {s.pumpTheses.length} theses <Status v={s.pumpStatus} />
      </p>
    </div>
  );
}

export function V1ResearchSnapshots({
  mint,
  snapshots,
  strongAt,snapshotsAvailable,historicalStatus,
}: {
  mint: string;
  snapshots: ResearchSnapshotView[];
  strongAt: number | null;
  snapshotsAvailable:boolean;
  historicalStatus:"recorded"|"not_recorded"|"unavailable";
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [passcode, setPasscode] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const entry = snapshots.find((s) => s.trigger.startsWith("auto")) ?? snapshots[0] ?? null;
  const latest = snapshots.length ? snapshots[snapshots.length - 1] : null;

  async function refresh() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/v1/tokens/" + mint + "/refresh-latest", { method: "POST", headers: { "x-keel-passcode": passcode }, cache: "no-store" });
      const j = (await res.json().catch(() => ({}))) as { error?: string; messages?: string[]; fomo?: string; social?: string; ai?: string; pump?: string };
      if (!res.ok) setMsg(j.error ?? "Refresh failed.");
      else {
        const base = "Saved new snapshot · FOMO " + j.fomo + " · social " + j.social + " · PumpFOMO " + j.pump + " · AI " + j.ai;
        setMsg([base, ...(j.messages ?? [])].join(" "));
        router.refresh();
      }
    } catch {
      setMsg("Refresh failed.");
    } finally {
      setPasscode("");
      setBusy(false);
    }
  }

  return (
    <section className="v1-panel">
      <div className="v1-section-head">
        <h2>Research snapshots: entry vs latest</h2>
        <button type="button" className="v1-btn" onClick={refresh} disabled={busy || !passcode.trim()}>
          {busy ? "Refreshing…" : "Refresh latest"}
        </button>
      </div>
      <label>Write passcode <input type="password" autoComplete="off" value={passcode} onChange={e=>setPasscode(e.target.value)} /></label>
      <p className="v1-muted" style={{ margin: "8px 0 12px", lineHeight: 1.5 }}>
        {strongAt?"Historical first STRONG entry "+ist(strongAt)+". ":historicalStatus==="unavailable"?"Legacy archive unavailable; no verdict inferred. ":"No dated legacy STRONG entry retained. "}
        {snapshotsAvailable?`${snapshots.length} selected stored snapshots (earliest plus up to19 latest); not whole-history totals.`:"Snapshot read unavailable; no count inferred."}
      </p>
      {msg ? <p className="v1-muted" style={{ margin: "0 0 10px" }}>{msg}</p> : null}
      {entry ? (
        <div className="v1-snap-grid">
          <SnapshotCard title={entry.trigger.startsWith("auto")?"Recorded automatic snapshot":"Earliest retained snapshot"} s={entry} />
          {latest && latest.id !== entry.id ? <SnapshotCard title="Latest snapshot" s={latest} /> : null}
        </div>
      ) : (
        <div className="v1-empty">
          <div className="v1-empty-title">{snapshotsAvailable?"No retained dated research snapshots":"Research snapshots unavailable"}</div>
          <p className="v1-muted">{snapshotsAvailable?"Optional manual research can save a snapshot.":"No absence inferred from an unavailable read."}</p>
        </div>
      )}
    </section>
  );
}
