"use client";

import { Ownership, type Facts } from "@/components/ui/ownership";
import { CodexLink } from "@/components/ui/codex-link";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Pause, Play, RefreshCw, Sparkles, ShieldAlert } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { deepnetsToken, gainPct, gmgnToken, istDateTime, istTime, pumpToken, short, tone, usd, xs } from "@/lib/ui/format";
import {legacySelectedBuyerLabel} from "@/lib/ui/legacy-feed-scope";
import type {LegacyBuyerScope,LegacyFeedBuyer} from "@/lib/v01/feed-buy-evidence";
import type { V01PublicAiCostEstimate, V01AiVerdict, V01DataQuality } from "@/lib/v01/types";

const PASSCODE_KEY = "keel_write_passcode";
const POLL_MS = 15_000;

export type V01LiveHeaderProps = {
  mint: string;
  symbol: string;
  name: string | null;
  image: string | null;
  basis: "lock" | "intel" | "seen" | null;
  lockConf: number | null;
  lockEntry: number | null;
  hasIntel: boolean;
  graduated: boolean;
  preGrad: boolean;
  waitedLock: boolean;
  deepnetsVerdict: string | null;
  initialLive: Facts & {
    generatedAt: number;
    mcap: number | null;
    priceAt: number | null;
    marketMetricClockAt:number|null;
    selectedBuyers:LegacyFeedBuyer[];selectedBuyerScope?:LegacyBuyerScope;
    nowX: number | null;
    peakX: number | null;
    liq: number | null;
    volH1: number | null;
    buysH1: number | null;
    sellsH1: number | null;
    holders: number | null;
    confidence: number | null;
    smartCount: number | null;
    kolCount: number | null;
    intelWalletCount: number;
    below5k: boolean;
    quality: V01DataQuality;
    milestoneCount: number;
    snapshotCount: number;
  };
  initialVerdicts: V01AiVerdict[];
  initialAiEstimate: V01PublicAiCostEstimate;
};

function fmtAgeSec(sec: number | null): string {
  if (sec == null) return "no quote";
  if (sec < 60) return sec + "s ago";
  const m = Math.round(sec / 60);
  if (m < 60) return m + "m ago";
  return Math.round(m / 60) + "h ago";
}

function verdictTone(v: V01AiVerdict["verdict"]): string {
  if (v === "STRONG") return "green";
  if (v === "WATCH") return "blue";
  if (v === "CAUTIOUS") return "amber";
  return "red";
}

export function V01DetailLiveClient(props: V01LiveHeaderProps) {
  const [live, setLive] = useState(props.initialLive);
  const [verdicts, setVerdicts] = useState<V01AiVerdict[]>(props.initialVerdicts);
  const [aiEstimate, setAiEstimate] = useState<V01PublicAiCostEstimate>(props.initialAiEstimate);
  const [polling, setPolling] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError,setRefreshError]=useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMsg, setAiMsg] = useState<string | null>(null);
  const [passcode, setPasscode] = useState("");
  const mountedRef = useRef(true);
  const requestId = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    try {
      const saved = sessionStorage.getItem(PASSCODE_KEY);
      if (saved) setPasscode(saved);
    } catch {}
    return () => { mountedRef.current = false; };
  }, []);

  const savePasscode = (val: string) => {
    setPasscode(val);
    try { sessionStorage.setItem(PASSCODE_KEY, val); } catch {}
  };

  const pollOnce = useCallback(async (silent = false) => {
    const id = ++requestId.current;
    if (!silent) setRefreshing(true);
    try {
      const res = await fetch("/api/v01/tokens/" + encodeURIComponent(props.mint), { cache: "no-store" });
      if (!res.ok) throw Error("Unavailable");
      const data = await res.json();
      if (!mountedRef.current || id !== requestId.current) return;
      setRefreshError(false);
      setLive({
        generatedAt: data.generatedAt,
        mcap: data.mcap,
        priceAt: data.priceAt,
        marketMetricClockAt:data.marketMetricClockAt??null,
        selectedBuyers:Array.isArray(data.selectedBuyers)?data.selectedBuyers:[],selectedBuyerScope:data.selectedBuyerScope,
        nowX: data.nowX,
        peakX: data.peakX,
        liq: data.liq,
        volH1: data.volH1,
        buysH1: data.buysH1,
        sellsH1: data.sellsH1,
        holders: data.holders,
        holderSource: data.holderSource,
        holderAt: data.holderAt,
        top10: data.top10,
        insiderPct: data.insiderPct,
        primaryPool: data.primaryPool,
        primaryLiqUsd: data.primaryLiqUsd,
        primaryLpLockPct: data.primaryLpLockPct,
        largestNonPoolPct: data.largestNonPoolPct,
        confidence: data.confidence,
        smartCount: data.smartCount,
        kolCount: data.kolCount,
        intelWalletCount: data.intelWalletCount,
        below5k: data.below5k,
        quality: data.quality,
        milestoneCount: data.milestoneCount,
        snapshotCount: data.snapshotCount,
      });
      if (Array.isArray(data.verdicts)) setVerdicts(data.verdicts);
      if (data.aiEstimate) setAiEstimate(data.aiEstimate);
    } catch {
      if(mountedRef.current&&id===requestId.current)setRefreshError(true);
    } finally {
      if (mountedRef.current && !silent) setRefreshing(false);
    }
  }, [props.mint]);

  useEffect(() => {
    if (!polling) return;
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void pollOnce(true);
    }, POLL_MS);
    return () => clearInterval(id);
  }, [polling, pollOnce]);

  const triggerVerdict = async (trigger: "initial" | "refresh") => {
    setAiBusy(true);
    setAiMsg(null);
    try {
      const res = await fetch("/api/v01/tokens/" + encodeURIComponent(props.mint) + "/verdict", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(passcode ? { "x-keel-passcode": passcode } : {}),
        },
        body: JSON.stringify({ trigger }),
      });
      const data = await res.json().catch(() => ({}));
      // The authenticated action result has its own legacy estimate. Refresh the strict public estimate instead.
      void pollOnce(true);
      if (!res.ok) {
        setAiMsg(data.error || "Could not run verdict (" + res.status + ").");
        return;
      }
      if (Array.isArray(data.verdicts)) setVerdicts(data.verdicts);
      setAiMsg("Verdict updated with latest live + snapshot data.");
    } finally {
      setAiBusy(false);
    }
  };

  const latestVerdict = verdicts[0] ?? null;
  const multTone = tone(live.nowX);

  return (
    <>
      <Ownership data={live}/>
      <header className="v01-topbar">
        <div className="v01-topbar-inner">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Link href="/v01" className="v01-btn ghost" style={{ padding: "5px 9px" }}>
              <ArrowLeft size={13} /> Pipzo V0.1
            </Link>
            <span style={{ fontWeight: 700, fontSize: 15 }}>{props.symbol}</span>
          </div>
          <div className="v01-top-actions">
            <span className={"v01-pill " + live.quality.level}>
              <span className={"v01-dot " + live.quality.level} />
              {live.quality.label} ({fmtAgeSec(live.quality.quoteAgeSec)})
            </span>
            <button type="button" className="v01-btn ghost" onClick={() => setPolling((p) => !p)} title="Toggle 15s stored snapshot refresh">
              {polling ? <Pause size={13} /> : <Play size={13} />} {istTime(live.generatedAt)}
            </button>
            <button type="button" className="v01-btn ghost" onClick={() => void pollOnce(false)} disabled={refreshing} aria-label="Refresh">
              <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} />
            </button>
          </div>
        </div>
      </header>

      <div className="v01-wrap">
        <p className="v01-muted" role="status">Stored Pipzo legacy MC · {live.priceAt!=null&&live.priceAt<=live.generatedAt?istDateTime(live.priceAt)+" IST":"quote clock unknown/invalid"} · not a live quote or verified return. {refreshError?"Refresh unavailable; showing previous stored snapshot.":""}</p>
        {/* Hero */}
        <section className="v01-section v01-panel">
          <div className="v01-card-top" style={{ flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
              <Avatar src={props.image} label={props.symbol} size={52} />
              <div style={{ minWidth: 0 }}>
                <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800, lineHeight: 1.15 }}>
                  {props.symbol} <span className="v01-muted" style={{ fontSize: 14, fontWeight: 500 }}>{props.name ?? ""}</span>
                </h1>
                <div className="v01-tags" style={{ marginTop: 6 }}>
                  {props.lockConf != null && <span className="v01-tag lock">Locked {Math.round(props.lockConf)}</span>}
                  {props.hasIntel && <span className="v01-tag intel">Keel Intel{live.intelWalletCount > 1 ? " · " + live.intelWalletCount + "w" : ""}</span>}
                  {live.smartCount != null && <span className="v01-tag green">Smart {live.smartCount}</span>}
                  {live.kolCount != null && <span className="v01-tag amber">KOL {live.kolCount}</span>}
                  {props.waitedLock && <span className="v01-tag lock">Waited Lock</span>}
                  {props.graduated ? <span className="v01-tag">Graduated</span> : props.preGrad ? <span className="v01-tag">Pre-grad</span> : null}
                  {props.deepnetsVerdict && <span className="v01-tag">Deepnets: {props.deepnetsVerdict}</span>}
                  {live.below5k && <span className="v01-tag red">Stored &lt;$5K</span>}
                  <span className="v01-tag" style={{ fontFamily: "monospace" }}>{short(props.mint)}</span>
                </div>
              </div>
            </div>
            <div className="v01-mc-col">
              <div style={{ fontSize: 26, fontWeight: 800, fontVariantNumeric: "tabular-nums" }}>{usd(live.mcap)}</div>
              <div className={"v01-mult " + multTone} style={{ fontSize: 14 }}>
                {xs(live.nowX)} {live.nowX != null ? "(" + gainPct(live.nowX) + ")" : ""} <span className="v01-muted">{props.basis ? "legacy stored vs " + props.basis + " · unvalidated" : ""}</span>
              </div>
            </div>
          </div>

          <div className="v01-stats" style={{ marginTop: 12 }}>
            <div className="v01-stat">
              <div className="v01-stat-label">Lock MC</div>
              <div className="v01-stat-val">{usd(props.lockEntry)}</div>
              <div className="v01-stat-sub">Conf {props.lockConf != null ? Math.round(props.lockConf) : live.confidence != null ? Math.round(live.confidence) : "Pending"}</div>
            </div>
            <div className="v01-stat">
              <div className="v01-stat-label">Legacy peak ratio</div>
              <div className="v01-stat-val" style={{ color: "var(--v01-green)" }}>{xs(live.peakX)}</div>
              <div className="v01-stat-sub">Now {xs(live.nowX)}</div>
            </div>
            <div className="v01-stat">
              <div className="v01-stat-label">Liquidity</div>
              <div className="v01-stat-val">{usd(live.liq)}</div>
              <div className="v01-stat-sub">Holders {live.holders ?? "Unavailable"}</div>
            </div>
            <div className="v01-stat">
              <div className="v01-stat-label">Stored market vol 1h</div>
              <div className="v01-stat-val">{usd(live.volH1)}</div>
              <div className="v01-stat-sub">{live.buysH1??"?"} B / {live.sellsH1??"?"} S · {live.marketMetricClockAt!=null&&live.marketMetricClockAt<=live.generatedAt?istDateTime(live.marketMetricClockAt)+" IST":"market clock unknown"}</div>
            </div>
          </div>

          <div className="v01-card-foot" style={{ marginTop: 12 }}>
            <div className="v01-muted">
              Selected-wallet retained receipts: {legacySelectedBuyerLabel(live)}{live.selectedBuyerScope?.available?` · ${live.selectedBuyerScope.sampleN??"?"}${live.selectedBuyerScope.capped?"+":""} buy receipts · as of ${istDateTime(live.selectedBuyerScope.asOf)} IST`:""}. Not lifetime counts or SOL spend; current selection only.
            </div>
            <div className="v01-links">
              <CodexLink mint={props.mint}/><a className="v01-ext" href={gmgnToken(props.mint)} target="_blank" rel="noreferrer">GMGN ↗</a>
              <a className="v01-ext" href={deepnetsToken(props.mint)} target="_blank" rel="noreferrer">Deepnets ↗</a>
              <a className="v01-ext" href={pumpToken(props.mint)} target="_blank" rel="noreferrer">Pump.fun ↗</a>
              <Link className="v01-ext" href={"/tokens/" + props.mint}>Keel page ↗</Link>
            </div>
          </div>
        </section>

        {/* AI Snapshot Judgement Panel */}
        <section className="v01-section v01-verdict-box" aria-label="AI Snapshot Judgement">
          <div className="v01-sec-head">
            <h2 style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Sparkles size={16} color="var(--v01-blue)" /> AI Snapshot Judgement
            </h2>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className={"v01-pill " + (aiEstimate.enabled&&aiEstimate.usageAvailable ? "green" : "amber")}>
                {!aiEstimate.usageAvailable?"Usage unavailable":aiEstimate.enabled ? "Gateway enabled (" + aiEstimate.todayCalls + "/" + aiEstimate.dailyCap + " today)" : "Paused (Flag OFF)"}
              </span>
              <input
                type="password"
                className="v01-input"
                placeholder="Passcode"
                value={passcode}
                onChange={(e) => savePasscode(e.target.value)}
                style={{ width: 115, padding: "4px 8px", fontSize: 12 }}
              />
              <button
                type="button"
                className="v01-btn primary"
                disabled={aiBusy || !aiEstimate.enabled || !aiEstimate.usageAvailable}
                onClick={() => void triggerVerdict(latestVerdict ? "refresh" : "initial")}
                title={aiEstimate.enabled ? "Run reasoning model over all snapshots + latest live data" : "Enable " + aiEstimate.envFlag + "=true first"}
              >
                <RefreshCw size={13} className={aiBusy ? "animate-spin" : ""} />
                {latestVerdict ? "Refresh Verdict (Latest)" : "Run Verdict"}
              </button>
            </div>
          </div>

          {aiMsg && <p className="v01-pill blue" style={{ marginBottom: 10 }}>{aiMsg}</p>}

          {!aiEstimate.enabled && (
            <div style={{ display: "flex", gap: 8, alignItems: "flex-start", padding: 10, borderRadius: 10, background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.28)", marginBottom: latestVerdict ? 12 : 0 }}>
              <ShieldAlert size={16} color="var(--v01-amber)" style={{ flexShrink: 0, marginTop: 2 }} />
              <div style={{ fontSize: 12, lineHeight: 1.5 }}>
                <strong>AI Gateway calls are off by default pending approval.</strong>{" "}
                Model: <code>{aiEstimate.model}</code> (fallback <code>{aiEstimate.fallbackModel}</code>) · est. ~{aiEstimate.estPromptTokens} in / {aiEstimate.estCompletionTokens} out tokens (~${aiEstimate.estCostPerCallUsd.toFixed(4)}/call) · daily cap {aiEstimate.dailyCap} calls/day (~${aiEstimate.estDailyCostAtCapUsd.toFixed(2)}/day max).{" "}
                Activation requires separate operator approval.
              </div>
            </div>
          )}

          {latestVerdict ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span className={"v01-pill " + verdictTone(latestVerdict.verdict)} style={{ fontSize: 13 }}>
                  {latestVerdict.verdict}{latestVerdict.conviction != null ? " · " + latestVerdict.conviction + "/100" : ""}
                </span>
                <span className="v01-muted">
                  {istDateTime(latestVerdict.createdAt)} IST · {latestVerdict.model} · {latestVerdict.snapshotCount} snapshots · MC {usd(latestVerdict.mcapAtVerdict)}
                </span>
              </div>
              <p style={{ margin: 0, fontSize: 14, lineHeight: 1.55 }}>{latestVerdict.summary}</p>
              {latestVerdict.storyArc && (
                <div style={{ fontSize: 12, color: "var(--v01-muted)", lineHeight: 1.5 }}>
                  <strong style={{ color: "var(--v01-text)" }}>Snapshot Story Arc:</strong> {latestVerdict.storyArc}
                </div>
              )}
              <div className="v01-detail-grid two" style={{ marginTop: 0 }}>
                {latestVerdict.bullPoints.length > 0 && (
                  <div className="v01-signal-item">
                    <strong style={{ fontSize: 12, color: "var(--v01-green)" }}>Supporting Evidence</strong>
                    <ul style={{ margin: "4px 0 0 16px", padding: 0, fontSize: 12, lineHeight: 1.5 }}>
                      {latestVerdict.bullPoints.map((p, i) => <li key={i}>{p}</li>)}
                    </ul>
                  </div>
                )}
                {latestVerdict.riskFlags.length > 0 && (
                  <div className="v01-signal-item">
                    <strong style={{ fontSize: 12, color: "var(--v01-red)" }}>Risk Flags</strong>
                    <ul style={{ margin: "4px 0 0 16px", padding: 0, fontSize: 12, lineHeight: 1.5 }}>
                      {latestVerdict.riskFlags.map((p, i) => <li key={i}>{p}</li>)}
                    </ul>
                  </div>
                )}
              </div>
              {latestVerdict.nextWatch && (
                <div style={{ fontSize: 12 }}>
                  <strong>Next to watch:</strong> <span className="v01-muted">{latestVerdict.nextWatch}</span>
                </div>
              )}
              {verdicts.length > 1 && (
                <details style={{ fontSize: 12 }}>
                  <summary className="v01-muted" style={{ cursor: "pointer" }}>Previous verdicts ({verdicts.length - 1})</summary>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
                    {verdicts.slice(1).map((v) => (
                      <div key={v.id} className="v01-signal-item">
                        <div><strong>{v.verdict}</strong> · {istDateTime(v.createdAt)} IST · MC {usd(v.mcapAtVerdict)} · {v.snapshotCount} snaps</div>
                        <div className="v01-muted">{v.summary}</div>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          ) : (
            <p className="v01-muted" style={{ margin: "8px 0 0" }}>
              No stored snapshot verdict yet for {props.symbol}. Once enabled, clicking "Run Verdict" reads all {live.snapshotCount} stored snapshots, {live.milestoneCount} milestones, theses, and live metrics to publish a full reasoning verdict.
            </p>
          )}
        </section>
      </div>
    </>
  );
}
