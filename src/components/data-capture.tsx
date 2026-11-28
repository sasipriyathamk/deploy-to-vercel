"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { FIELDS, GROUP_LABEL, SOURCE_LABEL, type FieldDef, type FieldValue, type GroupId, type MergedField, type SourceId } from "@/lib/capture/fields";
import type { CaptureSnapshotView, CaptureView } from "@/lib/capture/read";
import { A_PLUS_RULES } from "@/lib/capture/decision-rules";
import { FIELD_HELP, aPlusSentence, lockSentence, summarizeChange } from "@/lib/capture/explain";

const A_PLUS_FAIL: Record<string, string> = {
  liq_mc_lt_20_or_missing: "liquidity/MC < 20% or missing",
  safety_lt_70_or_missing: "safety < 70 or missing",
  top10_gt_40_or_invalid: "top-10 > 40% or invalid",
  pair_age_unknown: "pair age unknown",
  pair_age_lt_1h: "pair younger than 1h",
  path_a_no_vol_or_buy_pressure: "no vol/MC ≥ 0.10 and no buy pressure ≥ 60%",
  blowoff_1h_gt_100: "1h change > 100%",
  stale_low_vol_mc: "old pair with vol/MC < 0.15",
};

function metricText(key: string, v: unknown): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  if (key === "volMc") return v.toFixed(3);
  if (key === "pairAgeHours") return `${v.toFixed(1)}h`;
  if (key === "safety") return String(Math.round(v));
  return `${v.toFixed(1)}%`;
}

function ChangeSummary({ a, b }: { a: CaptureSnapshotView; b: CaptureSnapshotView }) {
  const [older, newer] = Date.parse(a.createdAt) <= Date.parse(b.createdAt) ? [a, b] : [b, a];
  const sum = summarizeChange(older.fields, newer.fields);
  return (
    <div className="k-cap-change">
      <p><b>What changed</b> ({KIND_LABEL[older.kind] ?? older.kind} {clock(older.createdAt)} → {KIND_LABEL[newer.kind] ?? newer.kind} {clock(newer.createdAt)}): {sum.headline}</p>
      {sum.lines.length > 3 ? <ul>{sum.lines.slice(3).map((l) => <li key={l}>{l}</li>)}</ul> : null}
    </div>
  );
}

function DecisionBlock({ view }: { view: CaptureView }) {
  const lock = view.lock;
  const ap = view.aPlus;
  if (!lock && !(ap && ap.firstQualifiedAt)) return null;
  return (
    <div className="k-cap-decision">
      {lock ? (
        <>
          <h4>Why it locked (Conf80) · {clock(lock.locked_at)}</h4>
          <p>{lockSentence(lock)}</p>
          <p className="k-dim">{lock.summary}. Values frozen {clock(lock.frozen_at)}.</p>
          <table className="k-cap-table">
            <thead><tr><th>Check</th><th>Value at lock</th><th>Rule</th><th>Result</th></tr></thead>
            <tbody>
              {lock.checks.map((c) => (
                <tr key={c.key}>
                  <td>{c.label}</td><td>{c.value}</td><td className="k-dim">{c.threshold}</td>
                  <td className={c.pass ? "k-cap-ok" : "k-cap-bad"}>{c.pass ? "pass" : "blocked"}{c.note ? <span className="k-dim"> · {c.note}</span> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {lock.score_breakdown ? (
            <p className="k-dim">Score parts: {Object.entries(lock.score_breakdown).filter(([, v]) => v !== 0 && v !== "" && v != null).map(([k, v]) => `${k} ${String(v)}`).join(" · ")}</p>
          ) : null}
          {lock.confidence_reasons.length ? <p className="k-dim">Confidence reasons: {lock.confidence_reasons.join(" · ")}</p> : null}
          {lock.gmgn ? <p className="k-dim">GMGN at lock: safety {lock.gmgn.safety ?? "—"} · momentum {lock.gmgn.momentum ?? "—"} · flow {lock.gmgn.flow ?? "—"}</p> : null}
        </>
      ) : null}
      {ap && ap.firstQualifiedAt ? (
        <>
          <h4>A+ since {clock(ap.firstQualifiedAt)} · {ap.path ?? "—"}{ap.qualifiedNow ? "" : " · no longer qualifies"}</h4>
          <p>{aPlusSentence(ap.path, ap.metricsAtQualify ?? ap.metricsNow)}</p>
          <table className="k-cap-table">
            <thead><tr><th>Factor</th><th>{ap.metricsAtQualifyRecorded ? "At A+ time" : "Latest (A+ snapshot not recorded)"}</th><th>Rule</th></tr></thead>
            <tbody>
              {A_PLUS_RULES.map((r) => (
                <tr key={r.key}><td>{r.label}</td><td>{metricText(r.key, (ap.metricsAtQualify ?? ap.metricsNow ?? {})[r.key])}</td><td className="k-dim">{r.rule}</td></tr>
              ))}
            </tbody>
          </table>
          {!ap.qualifiedNow && ap.failReasonsNow.length ? <p className="k-dim">Fails now: {ap.failReasonsNow.map((f) => A_PLUS_FAIL[f] ?? f).join(" · ")}</p> : null}
        </>
      ) : null}
    </div>
  );
}

const IST = "Asia/Calcutta";
const KIND_LABEL: Record<string, string> = {
  discovery: "Discovery",
  lock: "Conf80 lock",
  f15: "+15m",
  f60: "+1h",
  f360: "+6h",
  trigger: "Trigger",
  manual: "Refresh",
};
const ST_LABEL: Record<string, string> = { landed: "landed", missing: "missing", source_error: "source error", n_a: "n/a" };

function clock(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-IN", { timeZone: IST, day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso)) + " IST";
}

function compactNum(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return n.toFixed(a >= 100 ? 0 : a >= 1 ? 1 : 2);
}

function short(addr: string): string {
  return addr.length > 14 ? `${addr.slice(0, 4)}…${addr.slice(-4)}` : addr;
}

export function fmtValue(def: FieldDef | undefined, v: FieldValue | undefined): string {
  if (v == null) return "—";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "none";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "string") {
    if (def?.fmt === "addr") return short(v);
    if (def?.fmt === "time") return clock(v);
    return v;
  }
  switch (def?.fmt) {
    case "usd":
      return `$${compactNum(v)}`;
    case "price":
      return v >= 0.01 ? `$${v.toFixed(4)}` : `$${v.toPrecision(3)}`;
    case "pct":
      return `${v.toFixed(Math.abs(v) >= 10 ? 1 : 2)}%`;
    case "int":
      return Math.round(v).toLocaleString("en-IN");
    default:
      return Number.isInteger(v) ? String(v) : v.toFixed(2);
  }
}

function delta(def: FieldDef, a: FieldValue | undefined, b: FieldValue | undefined): string {
  if (typeof a === "number" && typeof b === "number") {
    if (def.fmt === "pct") {
      const d = b - a;
      return d === 0 ? "=" : `${d > 0 ? "+" : ""}${d.toFixed(1)} pts`;
    }
    if (a === 0) return b === 0 ? "=" : "new";
    const p = (b / a - 1) * 100;
    return Math.abs(p) < 0.05 ? "=" : `${p > 0 ? "+" : ""}${p.toFixed(Math.abs(p) >= 10 ? 0 : 1)}%`;
  }
  if (a == null && b == null) return "";
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null) ? "=" : "changed";
}

function coverageText(s: CaptureSnapshotView): string {
  if (s.total == null) return s.status === "running" ? "pulling…" : "queued";
  return `${s.landed}/${s.total}`;
}

function Coverage({ s }: { s: CaptureSnapshotView }) {
  if (s.total == null) return <p className="k-dim">Status: {s.status}. Sources not pulled yet.</p>;
  const w = (n: number | null) => `${((n ?? 0) / Math.max(1, s.total ?? 1)) * 100}%`;
  return (
    <div className="k-cap-cov">
      <div className="k-cap-bar" aria-hidden>
        <span className="landed" style={{ width: w(s.landed) }} />
        <span className="n_a" style={{ width: w(s.na) }} />
        <span className="missing" style={{ width: w(s.missing) }} />
        <span className="source_error" style={{ width: w(s.errors) }} />
      </div>
      <p className="k-dim">
        <b>{s.landed}/{s.total} landed</b> · {s.errors} source error · {s.missing} missing · {s.na} n/a
        {s.disagreements ? ` · ${s.disagreements} source disagreements` : ""} · {s.status}
        {s.attempts > 1 ? ` · ${s.attempts} passes` : ""}
      </p>
    </div>
  );
}

function SourceTable({ s, mint }: { s: CaptureSnapshotView; mint: string }) {
  const rows = [...s.sources];
  return (
    <div className="k-cap-scroll">
      <table className="k-cap-table">
        <thead>
          <tr><th>Source</th><th>Status</th><th>HTTP</th><th>Latency</th><th>Tries</th><th>Pulled</th><th>Note</th><th /></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.source}>
              <td>{SOURCE_LABEL[r.source] ?? r.source}</td>
              <td><span className={`k-cap-st ${r.status === "ok" ? "landed" : r.status === "error" ? "source_error" : "n_a"}`}>{r.status}</span></td>
              <td>{r.http ?? "—"}</td>
              <td>{r.latencyMs != null ? `${r.latencyMs}ms` : "—"}</td>
              <td>{r.attempts}</td>
              <td>{clock(r.fetchedAt)}</td>
              <td className="k-cap-note">{r.reason ?? ""}</td>
              <td>{r.hasRaw ? <a className="k-link" href={`/api/capture/raw?snapshot=${s.id}&source=${r.source}`} target="_blank" rel="noreferrer">raw</a> : null}</td>
            </tr>
          ))}
          {s.groups.includes(9) ? (
            <tr>
              <td>{SOURCE_LABEL.helius_once}</td>
              <td colSpan={6} className="k-cap-note">Shared by all snapshots of this token</td>
              <td><a className="k-link" href={`/api/capture/raw?source=helius_once&mint=${mint}`} target="_blank" rel="noreferrer">raw</a></td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

function altText(def: FieldDef, f: MergedField | undefined): string {
  if (!f?.alt) return "";
  return Object.entries(f.alt)
    .map(([src, v]) => `${SOURCE_LABEL[src as SourceId] ?? src}: ${fmtValue(def, v as FieldValue)}`)
    .join(" · ");
}

function GroupTable({ group, a, b }: { group: GroupId; a: CaptureSnapshotView; b: CaptureSnapshotView | null }) {
  const defs = FIELDS.filter((f) => f.group === group);
  return (
    <div className="k-cap-group">
      <h4>{GROUP_LABEL[group]}</h4>
      <div className="k-cap-scroll">
        <table className="k-cap-table">
          <thead>
            <tr>
              <th>Field</th>
              <th>{b ? `${KIND_LABEL[a.kind] ?? a.kind}` : "Value"}</th>
              {b ? <th>{KIND_LABEL[b.kind] ?? b.kind}</th> : null}
              {b ? <th>Δ</th> : null}
              <th>Source / status</th>
            </tr>
          </thead>
          <tbody>
            {defs.map((def) => {
              const fa = a.fields?.[def.key];
              const fb = b?.fields?.[def.key];
              const shown = b ? fb ?? fa : fa;
              const note = shown?.st === "landed" ? altText(def, shown) : shown?.r ?? "";
              return (
                <tr key={def.key}>
                  <td title={FIELD_HELP[def.key]}>{def.label}{FIELD_HELP[def.key] ? <span className="k-cap-help"> {FIELD_HELP[def.key]}</span> : null}</td>
                  <td className="k-cap-val">{fa ? fmtValue(def, fa.v) : <span className="k-dim">not in snapshot</span>}</td>
                  {b ? <td className="k-cap-val">{fb ? fmtValue(def, fb.v) : <span className="k-dim">not in snapshot</span>}</td> : null}
                  {b ? <td className="k-cap-delta">{fa && fb ? delta(def, fa.v, fb.v) : ""}</td> : null}
                  <td>
                    {shown ? (
                      <>
                        <span className={`k-cap-st ${shown.st}`}>{shown.st === "landed" && shown.s ? SOURCE_LABEL[shown.s] : ST_LABEL[shown.st]}</span>
                        {note ? <span className={`k-cap-note${shown.alt ? " alt" : ""}`}>{shown.alt ? "≠ " : ""}{note}</span> : null}
                      </>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const KEEL_KEYS: [string, string, FieldDef["fmt"]][] = [
  ["confidence", "Confidence", "num"],
  ["status", "Status", "text"],
  ["mcap_usd", "Market cap", "usd"],
  ["liq_usd", "Liquidity", "usd"],
  ["vol_h1", "Volume 1h", "usd"],
  ["chg_h1", "Change 1h", "pct"],
  ["top10_pct", "Top 10 (stored)", "pct"],
  ["rug_score", "RugCheck score", "num"],
  ["rug_insiders", "Graph insiders", "num"],
  ["gmgn_at", "GMGN data at", "time"],
];

function KeelKnew({ s }: { s: CaptureSnapshotView }) {
  if (!s.keel) return null;
  return (
    <div className="k-cap-group">
      <h4>What Keel itself knew {s.kind === "lock" ? "at the lock (frozen)" : "at this snapshot"}</h4>
      <dl className="k-grid">
        {KEEL_KEYS.map(([k, label, fmt]) => (
          <div key={k}>
            <dt>{label}</dt>
            <dd>{fmtValue({ key: k, label, group: 1, sources: [], fmt }, (s.keel?.[k] as FieldValue) ?? null)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function DataCapture({ mint, view }: { mint: string; view: CaptureView }) {
  const router = useRouter();
  const snaps = view.snapshots;
  const [sel, setSel] = useState<number | null>(snaps.length ? snaps[snaps.length - 1]!.id : null);
  const [cmp, setCmp] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const a = useMemo(() => snaps.find((s) => s.id === sel) ?? null, [snaps, sel]);
  const b = useMemo(() => (cmp != null && cmp !== sel ? snaps.find((s) => s.id === cmp) ?? null : null), [snaps, cmp, sel]);
  const latest = snaps[snaps.length - 1];

  async function refresh() {
    setBusy(true);
    setMsg("Pulling every source… (up to ~45s)");
    try {
      const res = await fetch("/api/capture/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mint }) });
      const json = (await res.json()) as { id?: number | null; note?: string; landed?: number; total?: number; error?: string };
      if (json.id) {
        setSel(json.id);
        setCmp(null);
      }
      setMsg(json.error ?? (json.total ? `Refreshed: ${json.landed}/${json.total} landed` : json.note ?? "Done"));
      router.refresh();
    } catch {
      setMsg("Refresh failed; try again.");
    } finally {
      setBusy(false);
    }
  }

  const groups = a ? (Array.from(new Set([...(a.groups ?? []), ...(b?.groups ?? [])])).sort((x, y) => x - y) as GroupId[]) : [];

  return (
    <details className="k-cap">
      <summary>
        <b>Data capture</b>
        <span className="k-dim">
          {snaps.length ? ` · ${snaps.length} snapshot${snaps.length === 1 ? "" : "s"} · latest ${KIND_LABEL[latest!.kind] ?? latest!.kind} ${coverageText(latest!)}` : view.available ? " · no snapshots yet" : " · not available"}
        </span>
      </summary>
      <div className="k-cap-body">
        <DecisionBlock view={view} />
        <div className="k-cap-actions">
          <button className="k-btn" type="button" onClick={refresh} disabled={busy}>{busy ? "Refreshing…" : "Refresh now"}</button>
          {msg ? <span className="k-dim">{msg}</span> : null}
          <a className="k-link k-dim" href="/coverage">Coverage by source →</a>
        </div>

        {snaps.length ? (
          <>
            <ol className="k-cap-flow">
              {snaps.map((s) => (
                <li key={s.id} className={`${s.id === sel ? "on" : ""}${s.id === cmp ? " cmp" : ""}`}>
                  <button type="button" onClick={() => setSel(s.id)} title={s.reason ?? undefined}>
                    <b>{KIND_LABEL[s.kind] ?? s.kind}</b>
                    <span>{clock(s.createdAt)}</span>
                    <span className={`k-cap-st ${s.errors ? "source_error" : s.total != null ? "landed" : "n_a"}`}>{coverageText(s)}</span>
                    {s.reason ? <span className="k-cap-note">{s.reason}</span> : null}
                  </button>
                  {s.id !== sel ? (
                    <button type="button" className="k-cap-cmpbtn" onClick={() => setCmp(cmp === s.id ? null : s.id)}>{cmp === s.id ? "× compare" : "compare"}</button>
                  ) : null}
                </li>
              ))}
            </ol>
            {view.once ? (
              <p className="k-dim">Helius launch + funding trace (once): {view.once.status}{view.once.capturedAt ? ` ${clock(view.once.capturedAt)}` : ""}{view.once.calls ? ` · ${view.once.calls} calls` : ""}{view.once.reason ? ` · ${view.once.reason}` : ""}</p>
            ) : null}
          </>
        ) : (
          <p className="k-dim">Snapshots start at discovery, at the Conf80 lock, then +15m / +1h / +6h and on volume or momentum moves. Press Refresh to pull one now.</p>
        )}

        {a ? (
          <>
            <h3>
              {KIND_LABEL[a.kind] ?? a.kind} · {clock(a.createdAt)}
              {b ? <> vs {KIND_LABEL[b.kind] ?? b.kind} · {clock(b.createdAt)}</> : null}
            </h3>
            {b ? <ChangeSummary a={a} b={b} /> : null}
            <Coverage s={b ?? a} />
            <details className="k-cap-sub">
              <summary>Sources for this snapshot ({(b ?? a).sources.length})</summary>
              <SourceTable s={b ?? a} mint={mint} />
            </details>
            <KeelKnew s={b ?? a} />
            {groups.map((g) => (
              <GroupTable key={g} group={g} a={a} b={b} />
            ))}
          </>
        ) : null}
      </div>
    </details>
  );
}
