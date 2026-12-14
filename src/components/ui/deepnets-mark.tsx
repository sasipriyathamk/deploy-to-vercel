"use client";

import { NOTE_MAX, parseReport } from "@/lib/ui/deepnets-report";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { dnBadgeLabel, type DeepnetsReview, type DnStatus } from "@/lib/ui/deepnets";

const PASS_KEY = "keel_write_passcode";

function Badge({ review }: { review: DeepnetsReview }) {
  const liq = review.safeLiquidity;
  return (
    <span className={`dn-badge ${review.status}`} title={review.note ?? undefined}>
      {dnBadgeLabel(review)}
      {liq != null ? (
        <span className={`dn-liq ${liq ? "yes" : "no"}`} title={liq ? "Safe liquidity source found" : "No safe liquidity source found"}>
          {liq ? "LIQ" : "no LIQ"}
        </span>
      ) : null}
    </span>
  );
}

export function DeepnetsMark({ mint, review }: { mint: string; review?: DeepnetsReview | null }) {
  const [saved, setSaved] = useState<DeepnetsReview | null>(review ?? null);
  useEffect(() => { setSaved(review ?? null); }, [review]);
  if (saved) return <Badge review={saved} />;
  return <DeepnetsForm mint={mint} onSaved={setSaved} />;
}

function DeepnetsForm({ mint, onSaved }: { mint: string; onSaved: (r: DeepnetsReview) => void }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<DnStatus>("clean");
  const [pct, setPct] = useState("");
  const [liq, setLiq] = useState<boolean | null>(null);
  const router = useRouter();
  const [note, setNote] = useState("");
  const parsed = parseReport(note);
  const [pass, setPass] = useState("");
  const [needPass, setNeedPass] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try { const v = sessionStorage.getItem(PASS_KEY); if (v) { setPass(v); setNeedPass(true); } } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onDoc = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDoc);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onDoc); };
  }, [open]);

  async function save() {
    setErr(null);
    if(note.length>NOTE_MAX){setErr("Report too long. Shorten before saving.");return;}
    if (status !== "clean") {
      const n = Number(pct);
      if (!pct.trim() || !Number.isFinite(n) || n < 0 || n > 100) { setErr("Enter wallet supply % between 0 and 100."); return; }
    }
    if (liq == null) { setErr("Say whether a safe liquidity source was found."); return; }
    setBusy(true);
    try {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (pass.trim()) {
        headers["x-keel-passcode"] = pass.trim();
        try { sessionStorage.setItem(PASS_KEY, pass.trim()); } catch { /* ignore */ }
      }
      const res = await fetch("/api/deepnets-reviews", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          mint,
          status,
          wallet_supply_pct: status === "clean" ? null : Number(pct),
          safe_liquidity: liq,
          note: note.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 && data.passcode) {
        setNeedPass(true);
        setErr("Enter the write passcode to save.");
        return;
      }
      if (res.status === 409 && data.review) {
        onSaved(data.review);
        setOpen(false);
        return;
      }
      if (!res.ok || !data.review) {
        setErr(data.error ?? data.reason ?? "Could not save.");
        return;
      }
      onSaved(data.review);
      router.refresh();
      setOpen(false);
    } catch {
      setErr("Could not save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="dn-wrap" ref={box}>
      <button type="button" className="dn-btn" title="Log Deepnets review (once)" aria-label="Log Deepnets review" onClick={() => { setOpen((v) => !v); setErr(null); }}>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.2 4.6 9 10 3.2" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open ? (
        <div className="dn-pop" role="dialog" aria-label="Deepnets review">
          <p className="dn-pop-h">Deepnets review <span>saves once, then locks</span></p>
          <div className="dn-seg" role="group" aria-label="Status">
            {([["clean", "Clean"], ["risky", "Risky"], ["dangerous", "Dangerous"]] as const).map(([v, label]) => (
              <button key={v} type="button" className={status === v ? `on ${v}` : v} onClick={() => setStatus(v)}>{label}</button>
            ))}
          </div>
          {status !== "clean" ? (
            <label className="dn-field">
              Wallet supply held
              <input type="number" min={0} max={100} step={0.1} inputMode="decimal" placeholder="e.g. 22" value={pct} onChange={(e) => setPct(e.target.value)} />
              <span className="dn-unit">%</span>
            </label>
          ) : null}
          <div className="dn-field">
            <span>Safe liquidity source found?</span>
            <div className="dn-seg sm">
              <button type="button" className={liq === true ? "on clean" : ""} onClick={() => setLiq(true)}>Yes</button>
              <button type="button" className={liq === false ? "on danger" : ""} onClick={() => setLiq(false)}>No</button>
            </div>
          </div>
          <label className="dn-field">
            Note <span className="dim">(optional)</span>
            <textarea rows={4} value={note} placeholder="Anything to remember · paste Deepnets report" onChange={e=>{
              const text=e.target.value;
              setNote(text);
              const report=parseReport(text);
              if(report){
                setStatus(report.status);
                setPct(report.tagged==null ? "" : String(report.tagged));
                setLiq(report.safeLiquidity);
              }
            }} />
            <small>{note.length}/{NOTE_MAX} · Public snapshot. Report facts go to AI. Check values before saving.</small>
            {parsed && <small>Detected {parsed.status} · tagged supply {parsed.tagged ?? "unknown"}% · top 10 {parsed.top10 ?? "unknown"}%</small>}
          </label>
          {needPass || pass ? (
            <label className="dn-field">
              Passcode
              <input type="password" autoComplete="off" value={pass} onChange={(e) => setPass(e.target.value)} />
            </label>
          ) : null}
          {err ? <p className="dn-err">{err}</p> : null}
          <div className="dn-actions">
            <button type="button" className="dn-cancel" onClick={() => setOpen(false)}>Cancel</button>
            <button type="button" className="dn-save" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </div>
      ) : null}
    </span>
  );
}
