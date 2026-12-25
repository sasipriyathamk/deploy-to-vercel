"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ResearchSnapshotView } from "@/lib/v1/research-snapshots";

const ist = (ms: number | null) =>
  ms == null ? "—" : new Date(ms + 5.5 * 3600_000).toISOString().replace("T", " ").slice(5, 16) + " IST";
const usd = (v: number | null) => (v == null ? "—" : v >= 1000 ? "$" + (v / 1000).toFixed(1) + "K" : "$" + v.toFixed(0));

function SnapshotCard({ title, s }: { title: string; s: ResearchSnapshotView }) {
  const ai = s.aiVerdict;
  return (
    <div style={{ flex: "1 1 320px", border: "1px solid #333", borderRadius: 8, padding: 12 }}>
      <h3 style={{ margin: "0 0 6px", fontSize: 15 }}>{title}</h3>
      <div style={{ opacity: 0.8, fontSize: 12, marginBottom: 8 }}>
        {ist(s.capturedAt)} · {s.trigger} · MC {usd(s.mcap)}
      </div>
      <p style={{ margin: "4px 0" }}>
        <b>AI verdict:</b>{" "}
        {ai ? [ai.verdict, ai.thesisScore != null ? "thesis " + ai.thesisScore + "/100" : null, ai.ceilingLabel ? "ceiling " + ai.ceilingLabel : null].filter(Boolean).join(" · ") : "none (" + (s.aiStatus ?? "—") + ")"}
      </p>
      {ai?.reasoning ? <p style={{ margin: "4px 0", fontSize: 13 }}>{ai.reasoning.slice(0, 500)}</p> : null}
      <p style={{ margin: "4px 0" }}>
        <b>FOMO:</b> {s.fomoCount ?? s.fomoClaims.length} claims ({s.fomoStatus ?? "—"})
      </p>
      <ul style={{ margin: "4px 0 8px 16px", padding: 0, fontSize: 13 }}>
        {s.fomoClaims.slice(0, 4).map((c, i) => (
          <li key={i}>@{(c.handle ?? "?")}: {(c.text ?? "").slice(0, 160)}</li>
        ))}
      </ul>
      <p style={{ margin: "4px 0" }}>
        <b>Social:</b> {s.socialPosts.length} posts, heat {s.socialHeat ?? "—"} ({s.socialStatus ?? "—"})
      </p>
      {s.socialSummary ? <p style={{ margin: "4px 0", fontSize: 13 }}>{s.socialSummary.slice(0, 400)}</p> : null}
      <p style={{ margin: "4px 0" }}>
        <b>PumpFOMO:</b> {s.pumpTheses.length} theses ({s.pumpStatus ?? "—"})
      </p>
    </div>
  );
}

export function V1ResearchSnapshots({
  mint,
  snapshots,
  strongAt,
}: {
  mint: string;
  snapshots: ResearchSnapshotView[];
  strongAt: number | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const entry = snapshots.find((s) => s.trigger.startsWith("auto")) ?? snapshots[0] ?? null;
  const latest = snapshots.length ? snapshots[snapshots.length - 1] : null;

  async function refresh() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/v1/tokens/" + mint + "/refresh-latest", { method: "POST" });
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
      setBusy(false);
    }
  }

  return (
    <section className="v1-panel">
      <h2>Research snapshots: entry vs latest</h2>
      <p style={{ opacity: 0.8, fontSize: 13 }}>
        {strongAt ? "First STRONG entry " + ist(strongAt) + ". " : "No STRONG entry saved for this token yet. "}
        Automatic capture runs once for a first STRONG entry or a promoted high-confidence first lock. {snapshots.length} snapshot{snapshots.length === 1 ? "" : "s"} stored.
      </p>
      <p>
        <button type="button" onClick={refresh} disabled={busy} style={{ padding: "6px 12px", cursor: "pointer" }}>
          {busy ? "Refreshing…" : "Refresh latest"}
        </button>
      </p>
      {msg ? <p style={{ fontSize: 13 }}>{msg}</p> : null}
      {entry ? (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <SnapshotCard title="Entry snapshot" s={entry} />
          {latest && latest.id !== entry.id ? <SnapshotCard title="Latest snapshot" s={latest} /> : null}
        </div>
      ) : (
        <p style={{ opacity: 0.7 }}>No research snapshots yet. Use Refresh latest to save one.</p>
      )}
    </section>
  );
}
