"use client";

import { CodexLink } from "@/components/ui/codex-link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { RefreshCw, Wallet, LayoutGrid, Table2, Pause, Play, ArrowLeft, Plus, Trash2, Check, Flame } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { ago, deepnetsToken, gainPct, gmgnToken, istTime, short, tone, usd, xs } from "@/lib/ui/format";
import {isSolanaAddress} from "@/lib/logic/address";
import {legacySelectedBuyerLabel} from "@/lib/ui/legacy-feed-scope";
import type { V01AvailableWallet, V01FeedResponse, V01TokenCard } from "@/lib/v01/types";

const PASSCODE_KEY = "keel_write_passcode";
const POLL_MS = 15_000;

function fmtAgeSec(sec: number | null): string {
  if (sec == null) return "no quote";
  if (sec < 60) return sec + "s ago";
  const m = Math.round(sec / 60);
  if (m < 60) return m + "m ago";
  return Math.round(m / 60) + "h ago";
}

export function V01FeedClient({ initial }: { initial: V01FeedResponse }) {
  const [feed, setFeed] = useState<V01FeedResponse>(initial);
  const [tab, setTab] = useState<V01FeedResponse["tab"]>(initial.tab);
  const [view, setView] = useState<"cards" | "table">("cards");
  const [q, setQ] = useState("");
  const [minConf, setMinConf] = useState<number>(0);
  const [freshOnly, setFreshOnly] = useState<boolean>(false);
  const [polling, setPolling] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(false);
  const [feedError,setFeedError]=useState<string|null>(null);
  const [walletDrawer, setWalletDrawer] = useState<boolean>(false);
  const [walletSearch, setWalletSearch] = useState<string>("");
  const [walletSearchState, setWalletSearchState] = useState<{query:string;limit:number;capped:boolean;asOf:number}|null>(null);
  const [walletSearchError, setWalletSearchError] = useState(false);
  const walletRequestId = useRef(0);
  const [availableWallets, setAvailableWallets] = useState<V01AvailableWallet[]>([]);
  const [manualAddr, setManualAddr] = useState<string>("");
  const [manualLabel, setManualLabel] = useState<string>("");
  const [passcode, setPasscode] = useState<string>("");
  const [walletMsg, setWalletMsg] = useState<string | null>(null);
  const [walletBusy, setWalletBusy] = useState<boolean>(false);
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

  const fetchFeed = useCallback(async (opts?: { silent?: boolean }) => {
    const id = ++requestId.current;
    if (!opts?.silent) setLoading(true);
    try {
      const params = new URLSearchParams({
        tab,
        q,
        conf: String(minConf),
        fresh: freshOnly ? "1" : "0",
        limit: "80",
      });
      const res = await fetch("/api/v01/feed?" + params.toString(), { cache: "no-store" });
      if (!res.ok) throw Error("Feed unavailable");
      const next = (await res.json()) as V01FeedResponse;
      if (mountedRef.current && id === requestId.current) {setFeed(next);setFeedError(null);}
    } catch {
      if(mountedRef.current&&id===requestId.current)setFeedError("Unable to refresh filters. Showing the previous feed snapshot.");
    } finally {
      if (mountedRef.current && id===requestId.current) setLoading(false);
    }
  }, [tab, q, minConf, freshOnly]);

  // Refetch on filter changes
  const firstLoadRef = useRef(true);
  useEffect(() => {
    if (firstLoadRef.current) { firstLoadRef.current = false; return; }
    const id = setTimeout(() => { void fetchFeed(); }, 180);
    return () => clearTimeout(id);
  }, [fetchFeed]);

  // Live 15s polling, paused when tab hidden
  useEffect(() => {
    if (!polling) return;
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void fetchFeed({ silent: true });
    }, POLL_MS);
    return () => clearInterval(id);
  }, [polling, fetchFeed]);

  const loadAvailableWallets = useCallback(async (search: string) => {
    const id=++walletRequestId.current;
    try {
      const res = await fetch("/api/v01/wallets?q=" + encodeURIComponent(search), { cache: "no-store" });
      if (!res.ok) throw new Error("directory unavailable");
      const data = (await res.json()) as { available: V01AvailableWallet[];scope:{query:string;limit:number;capped:boolean;asOf:number} };
      if (!Array.isArray(data.available)||!data.scope) throw new Error("directory unavailable");
      if (mountedRef.current && id===walletRequestId.current) {setAvailableWallets(data.available);setWalletSearchState(data.scope);setWalletSearchError(false);}
    } catch {if(mountedRef.current && id===walletRequestId.current)setWalletSearchError(true);}
  }, []);

  useEffect(() => {
    if (!walletDrawer) return;
    const id = setTimeout(() => { void loadAvailableWallets(walletSearch); }, 180);
    return () => clearTimeout(id);
  }, [walletDrawer, walletSearch, loadAvailableWallets]);

  const walletAction = async (method: "POST" | "PATCH" | "DELETE", body?: Record<string, unknown>, query?: string) => {
    setWalletBusy(true);
    setWalletMsg(null);
    try {
      const res = await fetch("/api/v01/wallets" + (query ?? ""), {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(passcode ? { "x-keel-passcode": passcode } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setWalletMsg(data.error || "Write rejected (" + res.status + "). Enter write passcode.");
        return false;
      }
      setWalletMsg("Updated selected wallets.");
      await Promise.all([fetchFeed(), loadAvailableWallets(walletSearch)]);
      return true;
    } finally {
      setWalletBusy(false);
    }
  };

  const enabledWallets = useMemo(() => feed.selectedWallets.filter((w) => w.enabled), [feed.selectedWallets]);
  const walletSummary = enabledWallets.length === 0
    ? "No wallets"
    : enabledWallets.length === 1
      ? enabledWallets[0]!.label
      : enabledWallets[0]!.label + " +" + (enabledWallets.length - 1);

  const nowMs = feed.generatedAt;

  return (
    <div className="v01-root">
      <header className="v01-topbar">
        <div className="v01-topbar-inner">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Link href="/v01" className="v01-brand">
              <span>Pipzo</span>
              <span className="v01-version">V0.1</span>
            </Link>
            <Link href="/" className="v01-btn ghost" style={{ padding: "4px 8px", fontSize: 11 }}>
              <ArrowLeft size={12} /> Keel
            </Link>
          </div>
          <div className="v01-top-actions">
            <span className={"v01-pill " + feed.quality.level} title={"Dated stored quote <=15m: " + feed.quality.fresh15m + "/" + feed.quality.totalActive + " active tokens"}>
              <span className={"v01-dot " + feed.quality.level} />
              Stored freshness {feed.quality.level === "red" ? "Aging" : "Unverified basis"} ({feed.quality.freshPct}%)
            </span>
            <button type="button" className="v01-btn" onClick={() => setWalletDrawer((v) => !v)}>
              <Wallet size={14} /> {walletSummary}
            </button>
            <button type="button" className="v01-btn ghost" onClick={() => setPolling((p) => !p)} title="Toggle 15s stored snapshot refresh">
              {polling ? <Pause size={13} /> : <Play size={13} />}
              <span>{istTime(feed.generatedAt)}</span>
            </button>
            <button type="button" className="v01-btn ghost" onClick={() => void fetchFeed()} disabled={loading} aria-label="Refresh now">
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            </button>
          </div>
        </div>
      </header>

      <div className="v01-wrap">
        <p className="v01-muted" role="status">{feed.scope?`Legacy stored dashboard metrics are unvalidated, not verified returns. Totals cover ${feed.scope.sampled} newest selected-wallet token records (cap ${feed.scope.cap}${feed.scope.capped?", older records excluded":""}) · as of ${istTime(feed.scope.asOf)} IST.`:"Dashboard sample scope unavailable."} {loading?"Refreshing filters; previous snapshot remains visible.":feedError??""}</p>
        {walletDrawer && (
          <section className="v01-drawer" aria-label="Selected wallets manager">
            <div className="v01-sec-head">
              <h2>Selected Buy Wallets (Pipzo V0.1 only)</h2>
              <span className="v01-muted">Current Pipzo selection only. Token source membership and dated receipt counts are separate; no wallet scoring or all-time buyer count is shown.</span>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
              <input
                type="password"
                className="v01-input"
                placeholder="Write passcode (for add/remove)"
                value={passcode}
                onChange={(e) => savePasscode(e.target.value)}
                style={{ flex: "1 1 180px" }}
              />
              {walletMsg && <span className="v01-pill blue">{walletMsg}</span>}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 }}>
              {feed.selectedWallets.length === 0 ? (
                <p className="v01-muted">No wallets selected. Add one below to pull tokens.</p>
              ) : (
                feed.selectedWallets.map((w) => (
                  <div key={w.address} className="v01-wallet-row">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>
                        {w.label}
                      </div>
                      <div className="v01-muted" style={{ fontFamily: "monospace", fontSize: 11 }}>{short(w.address)}</div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        disabled={walletBusy}
                        className={"v01-btn " + (w.enabled ? "primary" : "ghost")}
                        onClick={() => void walletAction("PATCH", { address: w.address, enabled: !w.enabled })}
                      >
                        {w.enabled ? "Enabled" : "Paused"}
                      </button>
                      <button
                        type="button"
                        disabled={walletBusy}
                        className="v01-btn danger"
                        onClick={() => void walletAction("DELETE", undefined, "?address=" + encodeURIComponent(w.address))}
                        aria-label={"Remove " + w.label}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
              <input
                className="v01-input"
                placeholder="Search Keel tracked wallets by label or address..."
                value={walletSearch}
                maxLength={100}
                onChange={(e) => setWalletSearch(e.target.value)}
                style={{ flex: "1 1 220px" }}
              />
            </div>
            <p className="v01-muted" role="status">{walletSearchError?"Directory unavailable; the previous results, if any, are retained.":!walletSearchState?"Loading wallet directory…":walletSearchState.query!==walletSearch.trim().slice(0,100)?"Refreshing wallet search…":`${availableWallets.length} matching directory entries${walletSearchState.capped?` · first ${walletSearchState.limit}, refine search`:""} · as of ${istTime(walletSearchState.asOf)} IST.`}</p>
            <div className="v01-scroll-box" style={{ maxHeight: 180, display: "flex", flexDirection: "column", gap: 5, marginBottom: 12 }}>
              {availableWallets.map((aw) => (
                <div key={aw.address} className="v01-wallet-row">
                  <div style={{ minWidth: 0 }}>
                    <span style={{ fontWeight: 600, fontSize: 12 }}>{aw.label}</span>{" "}
                    <span className="v01-muted" style={{ fontFamily: "monospace", fontSize: 11 }}>{short(aw.address)}</span>
                  </div>
                  <button
                    type="button"
                    disabled={walletBusy || aw.selected}
                    className={"v01-btn " + (aw.selected ? "ghost" : "primary")}
                    onClick={() => void walletAction("POST", { address: aw.address, label: aw.label })}
                  >
                    {aw.selected ? <><Check size={12} /> Active</> : <><Plus size={12} /> Add</>}
                  </button>
                </div>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                className="v01-input"
                placeholder="Or paste Solana wallet address..."
                value={manualAddr}
                onChange={(e) => setManualAddr(e.target.value)}
                style={{ flex: "2 1 220px" }}
              />
              <input
                className="v01-input"
                placeholder="Label (optional)"
                value={manualLabel}
                onChange={(e) => setManualLabel(e.target.value)}
                style={{ flex: "1 1 120px" }}
              />
              <button
                type="button"
                disabled={walletBusy || !manualAddr.trim()}
                className="v01-btn primary"
                onClick={async () => {
                  const ok = await walletAction("POST", { address: manualAddr.trim(), label: manualLabel.trim() || undefined });
                  if (ok) { setManualAddr(""); setManualLabel(""); }
                }}
              >
                <Plus size={13} /> Add wallet
              </button>
            </div>
          </section>
        )}

        {/* Separate V0.1 Stats */}
        <section className="v01-section" aria-label="Pipzo V0.1 Stats">
          <div className="v01-stats">
            <div className="v01-stat">
              <div className="v01-stat-label">Legacy outcome ratio (unvalidated)</div>
              <div className="v01-stat-val" style={{ color: feed.stats.winRatePct != null && feed.stats.winRatePct >= 50 ? "var(--v01-green)" : "var(--v01-text)" }}>
                {feed.stats.winRatePct != null ? feed.stats.winRatePct.toFixed(1) + "%" : "—"}
              </div>
              <div className="v01-stat-sub">{feed.stats.winCount}W / {feed.stats.lossCount}L (2x vs &lt;$5K)</div>
            </div>
            <div className="v01-stat">
              <div className="v01-stat-label">Stored above entry (legacy)</div>
              <div className="v01-stat-val" style={{ color: "var(--v01-green)" }}>{feed.stats.runningCount}</div>
              <div className="v01-stat-sub">&ge;$5K · fresh &le;2h · &gt;1x</div>
            </div>
            <div className="v01-stat">
              <div className="v01-stat-label">Stored MC (&ge;$5K)</div>
              <div className="v01-stat-val">{feed.stats.above5k}</div>
              <div className="v01-stat-sub">{feed.stats.lockedCount} locked · {feed.stats.intelCount} intel</div>
            </div>
            <div className="v01-stat">
              <div className="v01-stat-label">Legacy multiples</div>
              <div className="v01-stat-val">{feed.stats.hit2xCount} <span className="v01-muted">2x</span></div>
              <div className="v01-stat-sub">{feed.stats.hit3xCount} hit 3x · {feed.stats.hit5xCount} hit 5x</div>
            </div>
            <div className="v01-stat">
              <div className="v01-stat-label">Legacy peak ratio</div>
              <div className="v01-stat-val">{xs(feed.stats.bestPeakX)}</div>
              <div className="v01-stat-sub">Median {xs(feed.stats.medianPeakX)}{feed.stats.bestSymbol ? " · " + feed.stats.bestSymbol : ""}</div>
            </div>
            <div className="v01-stat">
              <div className="v01-stat-label">Below $5K</div>
              <div className="v01-stat-val" style={{ color: "var(--v01-muted)" }}>{feed.stats.below5k}</div>
              <div className="v01-stat-sub">Hidden from active · {feed.stats.totalTracked} sampled</div>
            </div>
          </div>
        </section>

        {/* Dedicated Running Section */}
        <section className="v01-section" aria-label="Running tokens">
          <div className="v01-sec-head">
            <h2 style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Flame size={16} color="var(--v01-green)" /> Stored above entry ({feed.running.length})
            </h2>
            <span className="v01-muted">Sample top 24 independently of list filters · dated stored quote &le;2h, MC &ge;$5K, above entry/lock MC</span>
          </div>
          {feed.running.length === 0 ? (
            <div className="v01-panel v01-muted">
              {enabledWallets.length === 0 ? "Enable at least one wallet to see running tokens." : "No sampled selected-wallet tokens are above entry in a dated stored quote."}
            </div>
          ) : (
            <div className="v01-running-grid">
              {feed.running.slice(0, 9).map((t) => (
                <div key={t.mint} className="v01-running-card">
                  <div className="v01-card-top">
                    <Link href={"/tokens/" + t.mint} prefetch={false} className="v01-id">
                      <Avatar src={t.image} label={t.symbol} size={36} />
                      <div style={{ minWidth: 0 }}>
                        <div className="v01-sym">{t.symbol}</div>
                        <div className="v01-name">{t.lock ? "Lock " + usd(t.lock.entry) + " · C" + Math.round(t.lock.conf) : "Seen " + usd(t.baseMcap)}</div>
                      </div>
                    </Link>
                    <div className="v01-mc-col">
                      <div className="v01-mc-val">{usd(t.mcap)}</div>
                      <div className="v01-mult up">{xs(t.nowX)} ({gainPct(t.nowX)})</div>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
                    <div className="v01-tags">
                      {t.intel && <span className="v01-tag intel">Intel {t.intel.walletCount > 1 ? t.intel.walletCount + "w" : ""}</span>}
                      {t.smartCount != null && t.smartCount > 0 && <span className="v01-tag green">Smart {t.smartCount}</span>}
                      {t.kolCount != null && t.kolCount > 0 && <span className="v01-tag amber">KOL {t.kolCount}</span>}
                      <span className="v01-tag">Peak {xs(t.peakX)}</span>
                    </div>
                    <div className="v01-links">
                      <CodexLink mint={t.mint}/><a className="v01-ext" href={gmgnToken(t.mint)} target="_blank" rel="noreferrer">GMGN ↗</a>
                      <a className="v01-ext" href={deepnetsToken(t.mint)} target="_blank" rel="noreferrer">Deepnets ↗</a><Link prefetch={false} className="v01-ext" href={"/v01/"+t.mint}>Archive</Link>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Controls & Feed */}
        <section className="v01-section">
          <div className="v01-controls">
            <div className="v01-tabs" role="tablist">
              {([
                ["active", "Active >=$5K (" + feed.stats.above5k + ")"],
                ["locked", "Locked (" + feed.stats.lockedCount + ")"],
                ["intel", "Keel Intel (" + feed.stats.intelCount + ")"],
                ["below5k", "Below $5K (" + feed.stats.below5k + ")"],
              ] as const).map(([key, lbl]) => (
                <button key={key} type="button" role="tab" aria-selected={tab === key} className={"v01-tab " + (tab === key ? "active" : "")} onClick={() => setTab(key)}>
                  {lbl}
                </button>
              ))}
            </div>
            <div className="v01-filters">
              <input className="v01-input" placeholder="Search within sample..." value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 165 }} />
              <select className="v01-input" value={minConf} onChange={(e) => setMinConf(Number(e.target.value))} aria-label="Minimum confidence">
                <option value={0}>Conf: Any</option>
                <option value={80}>Conf 80+</option>
                <option value={85}>Conf 85+</option>
                <option value={90}>Conf 90+</option>
              </select>
              {tab !== "below5k" && (
                <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, color: "var(--v01-muted)", cursor: "pointer" }}>
                  <input type="checkbox" checked={freshOnly} onChange={(e) => setFreshOnly(e.target.checked)} /> Fresh only
                </label>
              )}
              <div style={{ display: "inline-flex", gap: 4 }}>
                <button type="button" className={"v01-btn " + (view === "cards" ? "primary" : "ghost")} onClick={() => setView("cards")} aria-label="Cards view">
                  <LayoutGrid size={14} /> Cards
                </button>
                <button type="button" className={"v01-btn " + (view === "table" ? "primary" : "ghost")} onClick={() => setView("table")} aria-label="Table view">
                  <Table2 size={14} /> Table
                </button>
              </div>
            </div>
          </div>

          <div className="v01-sec-head" style={{ marginTop: 12 }}>
            <div className="v01-muted">Showing {feed.items.length} of {feed.totalMatching} matching sampled tokens.{feed.scope?<> Newest {feed.scope.sampled} selected-wallet token records (cap {feed.scope.cap}{feed.scope.capped?", older records outside sample":""}) · as of {istTime(feed.scope.asOf)} IST. </>:" Sample scope unavailable. "}Recent selected-wallet buy labels: dated retained receipts in 30d, up to 500 per displayed token; not lifetime counts or holdings.</div>
            {isSolanaAddress(q.trim())&&<Link prefetch={false} href={"/tokens/"+q.trim()} className="v01-btn ghost">Open exact mint in Keel (outside feed scope) →</Link>}
          </div>

          {feed.items.length === 0 ? (
            <div className="v01-panel v01-muted">
              {enabledWallets.length === 0
                ? "No wallets are currently enabled for Pipzo V0.1. Open the wallet selector above to enable Main or another wallet."
                : "No tokens match within the displayed sample. Older records may exist; open an exact mint in Keel."}
            </div>
          ) : view === "cards" ? (
            <div className="v01-cards">
              {feed.items.map((t) => <TokenCard key={t.mint} t={t} nowMs={nowMs} />)}
            </div>
          ) : (
            <div className="v01-table-wrap">
              <table className="v01-table">
                <thead>
                  <tr>
                    <th>Token</th>
                    <th className="r">MC / Now</th>
                    <th className="r">Lock MC / Conf</th>
                    <th className="r">Peak</th>
                    <th>Intel / Smart / KOL</th>
                    <th>Quality</th>
                    <th>Links</th>
                  </tr>
                </thead>
                <tbody>
                  {feed.items.map((t) => {
                    const multTone = tone(t.nowX);
                    return (
                      <tr key={t.mint}>
                        <td>
                          <Link href={"/tokens/" + t.mint} prefetch={false} style={{ display: "flex", alignItems: "center", gap: 8, textDecoration: "none", color: "inherit" }}>
                            <Avatar src={t.image} label={t.symbol} size={28} />
                            <div>
                              <div style={{ fontWeight: 700 }}>{t.symbol}</div>
                              <div className="v01-muted" style={{ fontSize: 10 }}>{legacySelectedBuyerLabel(t)}</div>
                            </div>
                          </Link>
                        </td>
                        <td className="r">
                          <div style={{ fontWeight: 700 }}>{usd(t.mcap)}</div>
                          <div className={"v01-mult " + multTone}>{xs(t.nowX)}</div>
                        </td>
                        <td className="r">
                          <div>{t.lock ? usd(t.lock.entry) : usd(t.baseMcap)}</div>
                          <div className="v01-muted">{t.lock ? "Conf " + Math.round(t.lock.conf) : t.confidence != null ? "Conf " + Math.round(t.confidence) : "Pending"}</div>
                        </td>
                        <td className="r">
                          <div style={{ fontWeight: 600 }}>{xs(t.peakX)}</div>
                          {t.lock?.hit2x && <span className="v01-tag green">2x</span>}
                        </td>
                        <td>
                          <div className="v01-tags">
                            {t.intel && <span className="v01-tag intel">Intel{t.intel.walletCount > 1 ? " " + t.intel.walletCount + "w" : ""}</span>}
                            {t.smartCount != null && <span className="v01-tag green">S:{t.smartCount}</span>}
                            {t.kolCount != null && <span className="v01-tag amber">K:{t.kolCount}</span>}
                            {t.lock?.waitedLock && <span className="v01-tag lock">Waited</span>}
                          </div>
                        </td>
                        <td>
                          <span className={"v01-pill " + t.quality.level} style={{ padding: "2px 7px", fontSize: 10 }}>
                            <span className={"v01-dot " + t.quality.level} />
                            {fmtAgeSec(t.quality.quoteAgeSec)}
                          </span>
                        </td>
                        <td>
                          <div className="v01-links">
                            <CodexLink mint={t.mint}/><a className="v01-ext" href={gmgnToken(t.mint)} target="_blank" rel="noreferrer">GMGN</a>
                            <a className="v01-ext" href={deepnetsToken(t.mint)} target="_blank" rel="noreferrer">DN</a><Link prefetch={false} className="v01-ext" href={"/v01/"+t.mint}>Archive</Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function TokenCard({ t, nowMs }: { t: V01TokenCard; nowMs: number }) {
  const multTone = tone(t.nowX);
  return (
    <article className="v01-card">
      <div className="v01-card-top">
        <Link href={"/tokens/" + t.mint} prefetch={false} className="v01-id">
          <Avatar src={t.image} label={t.symbol} size={40} />
          <div style={{ minWidth: 0 }}>
            <div className="v01-sym">{t.symbol}</div>
            <div className="v01-name">{t.name || short(t.mint)}</div>
          </div>
        </Link>
        <div className="v01-mc-col">
          <div className="v01-mc-val">{usd(t.mcap)}</div>
          <div className={"v01-mult " + multTone}>
            {xs(t.nowX)} {t.nowX != null ? "(" + gainPct(t.nowX) + ")" : ""}
          </div>
        </div>
      </div>

      <div className="v01-metrics-row">
        <div>
          <div className="v01-m-label">Locked MC</div>
          <div className="v01-m-val">{t.lock ? usd(t.lock.entry) : usd(t.baseMcap)}</div>
        </div>
        <div>
          <div className="v01-m-label">Conf Locked</div>
          <div className="v01-m-val">{t.lock ? Math.round(t.lock.conf) : t.confidence != null ? Math.round(t.confidence) : "Pending"}</div>
        </div>
        <div>
          <div className="v01-m-label">Peak / Liq</div>
          <div className="v01-m-val">{xs(t.peakX)} · {usd(t.liqUsd)}</div>
        </div>
      </div>

      <div className="v01-tags">
        {t.lock && <span className="v01-tag lock">Locked {Math.round(t.lock.conf)}</span>}
        {t.intel && <span className="v01-tag intel">Keel Intel{t.intel.walletCount > 1 ? " · " + t.intel.walletCount + "w" : ""}</span>}
        {t.smartCount != null && <span className="v01-tag green">Smart {t.smartCount}</span>}
        {t.kolCount != null && <span className="v01-tag amber">KOL {t.kolCount}</span>}
        {t.lock?.waitedLock && <span className="v01-tag lock">Waited Lock</span>}
        {t.graduated ? <span className="v01-tag">Graduated</span> : t.preGrad ? <span className="v01-tag">Pre-grad</span> : null}
        {t.deepnetsVerdict && <span className="v01-tag">{t.deepnetsVerdict}</span>}
        {t.below5k && <span className="v01-tag red">Stored &lt;$5K</span>}
      </div>

      <div className="v01-card-foot">
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <span className={"v01-dot " + t.quality.level} title={t.quality.label + " (" + fmtAgeSec(t.quality.quoteAgeSec) + ")"} />
          <span className="v01-muted" style={{ fontSize: 11 }}>
            {legacySelectedBuyerLabel(t)} · {t.priceAt ? ago(t.priceAt, nowMs) : "unpriced"}
          </span>
        </div>
        <div className="v01-links">
          <CodexLink mint={t.mint}/><a className="v01-ext" href={gmgnToken(t.mint)} target="_blank" rel="noreferrer">GMGN ↗</a>
          <a className="v01-ext" href={deepnetsToken(t.mint)} target="_blank" rel="noreferrer">Deepnets ↗</a>
          <Link className="v01-ext" href={"/v01/" + t.mint} prefetch={false}>V0.1 archive →</Link>
        </div>
      </div>
    </article>
  );
}
