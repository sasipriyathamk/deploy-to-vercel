"use client";

import { useEffect, useState } from "react";
import { ago, istDateTime, usd } from "@/lib/ui/format";

type Thesis = { id: string; handle: string; text: string; mcap: number | null; likes: number; at: number };
type FomoRes =
  | { ok: true; stale: boolean; fetchedAt: number; total: number | null; items: Thesis[]; lockAt: number | null; preLock: { fetched: number; more: boolean } | null }
  | { ok: false; reason: string };
type Verdict = { stance: string; confidence: number | null; model: string; createdAt: number; mcapAtVerdict: number | null; stale: boolean; generated?: boolean; body: { bullPoints: string[]; risks: string[]; invalidation: string; rationale: string } };
type AiRes =
  | { ok: true; story: { text: string; thesisCount: number; at: number } | { reason: string }; verdict: Verdict | { reason: string } }
  | { ok: false; reason: string };

const GATEWAY_MSG = "AI is not active yet: Vercel AI Gateway needs a card on file to release its free credit.";
const REASON: Record<string, string> = {
  missing_env: "FOMO is not configured.", auth: "FOMO sign-in failed.", unauthorized: "FOMO rejected the session.", rate_limited: "FOMO is rate limiting, try again soon.",
  blocked: "FOMO blocked the request.", http_error: "FOMO returned an error.", timeout: "FOMO timed out.", bad_json: "FOMO returned an unreadable reply.", not_found: "Token not found.", queued: "No saved FOMO receipt yet. Eligible tokens are processed by the research queue.",
};

function useJson<T>(url: string, interval = 0): { data: T | null; failed: boolean; loading: boolean } {
  const [state, setState] = useState<{ data: T | null; failed: boolean; loading: boolean }>({ data: null, failed: false, loading: true });
  useEffect(() => {
    if (!url) return;
    const ac = new AbortController();
    let busy=false;
    const fetchOnce=()=>{if(busy)return;busy=true;void fetch(url, { signal: ac.signal, cache: "no-store" })
      .then((r) => r.json() as Promise<T>)
      .then((data) => setState({ data, failed: false, loading: false }))
      .catch((e) => { if (!ac.signal.aborted) setState({ data: null, failed: true, loading: false }); void e; }).finally(()=>{busy=false;});};
    fetchOnce();const timer=interval?setInterval(fetchOnce,interval):undefined;
    return () => {ac.abort();clearInterval(timer);};
  }, [url,interval]);
  return state;
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn-s" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => undefined); }}>
      {done ? "Copied" : label}
    </button>
  );
}

const STANCE_CLASS: Record<string, string> = { buy: "t-win", watch: "t-watch", avoid: "t-loss" };

export function verdictText(symbol: string, v: Verdict): string {
  return [`AI verdict (experimental) for ${symbol}: ${v.stance.toUpperCase()}${v.confidence != null ? ` · confidence ${v.confidence}` : ""}`, `Bull: ${v.body.bullPoints.join("; ")}`, `Risks: ${v.body.risks.join("; ")}`, `Invalidation: ${v.body.invalidation}`, `Why: ${v.body.rationale}`].join("\n");
}

export function ThesisPanel({ mint, symbol, locked }: { mint: string; symbol: string; locked: boolean }) {
  const fomo = useJson<FomoRes>(`/api/token-fomo/${mint}`,60_000);
  // The AI call starts only after the thesis log has settled, so the log never waits on a model.
  const [requestedAi,setRequestedAi]=useState(false);
  const [passcode,setPasscode] = useState("");
  const [ai,setAi] = useState<{data:AiRes|null;loading:boolean}>({data:null,loading:false});
  const [aiError,setAiError] = useState("");
  async function requestAi(){
    setRequestedAi(true);setAiError("");setAi({data:null,loading:true});
    try {
      const res=await fetch(`/api/token-ai/${mint}`, {cache:"no-store",headers:{"x-keel-passcode":passcode}});
      const data=await res.json();
      if (!res.ok) { setAiError(data.error ?? "AI analysis unavailable.");setRequestedAi(false); }
      setAi({data:res.ok?data:null,loading:false});
    } catch { setAiError("AI analysis unavailable.");setAi({data:null,loading:false});setRequestedAi(false); }
    finally {setPasscode("");}
  }
  const [now] = useState(() => Date.now());
  const f = fomo.data && fomo.data.ok ? fomo.data : null;
  const lockAt = f?.lockAt ?? null;
  const aiOk = ai.data && ai.data.ok ? ai.data : null;
  const story = aiOk && "text" in aiOk.story ? aiOk.story : null;
  const verdict = aiOk && "stance" in aiOk.verdict ? aiOk.verdict : null;
  const aiLoading = requestedAi && ai.loading;
  const aiButton=<div><label>Write passcode <input type="password" autoComplete="off" value={passcode} onChange={e=>setPasscode(e.target.value)}/></label> <button className="btn-s" type="button" disabled={!passcode.trim() || fomo.loading || ai.loading} onClick={()=>void requestAi()}>Generate AI analysis (may use credits)</button>{aiError && <p role="status">{aiError}</p>}</div>;

  return (
    <>
      {locked ? (
        <section className="card pad">
          <div className="sec-h"><h2>AI verdict <span className="tag t-muted">experimental</span></h2><span className="dim">display only · does not change confidence, locks, Intel or alerts</span></div>
          {verdict ? (
            <div className="verdict">
              <div className="verdict-top">
                <span className={`tag ${STANCE_CLASS[verdict.stance] ?? "t-muted"} stance`}>{verdict.stance.toUpperCase()}</span>
                {verdict.confidence != null ? <span className="num"><b>{verdict.confidence}</b><span className="dim">/100 confidence</span></span> : null}
                <span className="dim vmeta">{istDateTime(verdict.createdAt)} IST · {verdict.model.split("/").pop()}{verdict.mcapAtVerdict ? ` · at ${usd(verdict.mcapAtVerdict)}` : ""}{verdict.stale ? " · inputs changed, refreshes soon" : ""}</span>
                <CopyButton text={verdictText(symbol, verdict)} />
              </div>
              <div className="vcols">
                <div><h3>Bull points</h3><ul>{verdict.body.bullPoints.map((b, i) => <li key={i}>{b}</li>)}</ul></div>
                <div><h3>Risks</h3><ul>{verdict.body.risks.map((b, i) => <li key={i}>{b}</li>)}</ul></div>
              </div>
              <p className="vline"><b>Invalidation:</b> {verdict.body.invalidation}</p>
              <p className="vline dim">{verdict.body.rationale}</p>
            </div>
          ) : !requestedAi ? aiButton : aiLoading ? <p className="dim">Reading snapshots and theses…</p> : <p className="dim">{aiOk && "reason" in aiOk.verdict && aiOk.verdict.reason === "gateway_credit" ? GATEWAY_MSG : "Verdict unavailable right now."}</p>}
        </section>
      ) : null}

      <section className="card pad">
        <div className="sec-h">
          <h2>Thesis log <span className="dim fomo-src">FOMO</span></h2>
          <span className="dim">{f ? `${f.total ?? f.items.length} total · showing ${f.items.length}${f.stale ? " · older receipt" : ""}` : ""}</span>
        </div>
        {f&&<p className="dim">Received {istDateTime(f.fetchedAt)} IST · published times below are not receipt times.</p>}
        <div className="story">
          <div className="story-h"><b>Story</b>{story ? <CopyButton text={story.text} label="Copy story" /> : null}</div>
          {story ? (
            <p className="story-t">{story.text}</p>
          ) : !requestedAi ? aiButton : aiLoading ? <p className="dim">Writing the story…</p>
            : aiOk && "reason" in aiOk.story && aiOk.story.reason === "no_theses" ? <p className="dim">No theses yet, nothing to summarise.</p>
            : <p className="dim">{aiOk && "reason" in aiOk.story && aiOk.story.reason === "gateway_credit" ? GATEWAY_MSG : "Story unavailable."}</p>}
          {story ? <small className="dim">AI summary of {story.thesisCount} theses · {istDateTime(story.at)} IST</small> : null}
        </div>
        {fomo.loading ? <p className="dim">Loading saved FOMO theses…</p>
          : f ? (f.items.length ? (
            <ul className="theses">
              {f.items.map((t) => {
                const after = lockAt != null ? t.at > lockAt : null;
                return (
                  <li key={t.id}>
                    <div className="th-h">
                      <b>@{t.handle}</b>
                      {after == null ? null : <span className={`tag ${after ? "t-open" : "t-lock"}`}>{after ? "published after lock" : "published before lock"}</span>}
                      <span className="dim">{istDateTime(t.at)} IST · {ago(t.at, now)} ago</span>
                      <span className="dim th-r">{t.mcap != null ? `${usd(t.mcap)} MC` : ""}{t.likes ? ` · ♥ ${t.likes}` : ""}</span>
                    </div>
                    <p>{t.text}</p>
                  </li>
                );
              })}
            </ul>
          ) : <p className="dim">No theses written for this token yet.</p>)
          : <p className="dim">{REASON[(fomo.data && !fomo.data.ok ? fomo.data.reason : "http_error")] ?? "Thesis log unavailable."} The rest of the page is unaffected.</p>}
        {f && f.preLock && f.preLock.more ? <small className="dim">More than {f.preLock.fetched} theses were written in the 6h before the lock; the earliest are shown.</small> : null}
      </section>
    </>
  );
}
