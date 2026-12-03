"use client";

import { AppNav } from "@/components/app-nav";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ago, dexUrl, gmgnUrl, istStamp, mc, pct, plainPct, solscanTokenUrl, solscanTxUrl } from "@/lib/intel/format";
import { filterIntelRows, type IntelListFilter } from "@/lib/intel/list-filter";
import { drawdownPct, gainPct, intelStats, peakGainPct, type IntelStatBlock } from "@/lib/intel/stats";
import { IntelTable } from "@/components/intel/intel-table";
import { SOURCE_LABEL, tierLabel, tierOf } from "@/lib/intel/tier";
import { SOURCE_SHORT, SOURCE_TEXT, type SourceLabel } from "@/lib/sources/labels";
import { SocialBadges } from "@/components/socials/badges";
import type { IntelCard, IntelDetail, IntelLiveResponse, IntelPending } from "@/lib/intel/types";

type Sort = "new" | "gain" | "peak";
const POLL_MS = 20_000;

function tone(v: number | null): string {
  return v == null ? "" : v > 0 ? " up" : v < 0 ? " dn" : "";
}

/** Keel conf colour: green 85+, teal 78-84, amber 70-76 (entered under the old 70 rule), red below 70 (legacy only), grey when unknown. */
/** Subtle tag for the data source behind the live numbers. Plain DexScreener shows nothing. */
const marketSourceNote = (s: string | null): string =>
  !s || s === "dexscreener" ? "" : ` · via ${({ dex_pair: "DexScreener (live pool)", jupiter: "Jupiter", gmgn: "GMGN", "dex+jupiter": "DexScreener + Jupiter" } as Record<string, string>)[s] ?? s}`;

export function confTone(v: number | null | undefined): string {
  if (v == null) return "c-na";
  return v >= 85 ? "c-hi" : v >= 77 ? "c-good" : v >= 70 ? "c-ok" : "c-lo";
}

function ConfBadge({ v, label = "Keel conf" }: { v: number | null; label?: string }) {
  return (
    <div className={`ki-conf ${confTone(v)}`} title="Keel conf score frozen at entry">
      <b>{v != null ? Math.round(v) : "—"}</b>
      <i>{label}</i>
    </div>
  );
}

function Icon({ kind }: { kind: "gmgn" | "dex" | "scan" }) {
  // Monochrome glyphs. GMGN: candles; Dex: bars; Solscan: magnifier.
  if (kind === "gmgn") return (<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M7 4v3M7 17v3M17 7v3M17 14v4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /><rect x="5" y="7" width="4" height="10" rx="1.2" fill="currentColor" /><rect x="15" y="10" width="4" height="4" rx="1.2" fill="currentColor" /></svg>);
  if (kind === "dex") return (<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 19V11M10 19V6M15 19V13M20 19V9" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>);
  return (<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="11" cy="11" r="6" fill="none" stroke="currentColor" strokeWidth="2.2" /><path d="M16 16l4 4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>);
}

function Links({ mint }: { mint: string }) {
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <span className="ki-links" onClick={stop}>
      <a className="ki-ic ki-ic-gmgn" href={gmgnUrl(mint)} target="_blank" rel="noopener noreferrer" aria-label="Open on GMGN" title="GMGN"><Icon kind="gmgn" /></a>
      <a className="ki-ic" href={dexUrl(mint)} target="_blank" rel="noopener noreferrer" aria-label="Open on DexScreener" title="DexScreener"><Icon kind="dex" /></a>
      <a className="ki-ic" href={solscanTokenUrl(mint)} target="_blank" rel="noopener noreferrer" aria-label="Open on Solscan" title="Solscan"><Icon kind="scan" /></a>
    </span>
  );
}

function Logo({ src, sym }: { src: string | null; sym: string }) {
  const [bad, setBad] = useState(false);
  if (!src || bad) return <span className="ki-logo ki-logo-fallback" aria-hidden="true">{sym.slice(0, 2).toUpperCase()}</span>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="ki-logo" src={src} alt="" width={44} height={44} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBad(true)} />;
}

function PendRow({ p, now }: { p: IntelPending; now: number }) {
  return (
    <li>
      <span className="ki-p-sym">{p.s}<em>×{p.n}</em></span>
      <span className="ki-p-num">{p.cf != null ? Math.round(p.cf) : "—"} · {mc(p.mc)}</span>
      <span className="ki-p-why">{p.why}{p.ck ? ` · scored ${ago(p.ck, now)} ago` : ""}</span>
    </li>
  );
}

function Card({ c, now, onOpen }: { c: IntelCard; now: number; onOpen: (m: string) => void }) {
  const g = gainPct(c.e, c.c, c.d);
  const p = peakGainPct(c.e, c.pk, c.c);
  const peakMc = c.e != null ? Math.max(c.e, c.pk ?? 0, c.c ?? 0) : c.pk;
  return (
    <article className={`ki-card${c.d ? " ki-dead" : ""}`} role="button" tabIndex={0} onClick={() => onOpen(c.m)}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(c.m); } }} aria-label={`${c.s}, Keel Intel ${c.n1}`}>
      <div className="ki-top">
        <Logo src={c.img} sym={c.s} />
        <div className="ki-id">
          <div className="ki-sym">{c.s}</div>
          <div className="ki-name">{c.n ?? c.m.slice(0, 8)}</div>
        </div>
        <div className="ki-badges">
          <ConfBadge v={c.cf} />
          <div className="ki-badge" title={c.n1 > c.n0 ? `Entered at ${c.n0} wallets, now ${c.n1}` : `${c.n1} tracked wallets bought`}>
            <b>{c.n1}</b>
            <i>Keel Intel</i>
          </div>
        </div>
      </div>
      <div className="ki-when">
        <span>{istStamp(c.at)}</span><span className="ki-dot" />
        <span>{ago(c.at, now)} ago</span>
        {c.n1 > c.n0 ? <><span className="ki-dot" /><span className="ki-grow">entered at {c.n0}</span></> : null}
      </div>
      <div className="ki-nums">
        <div><label>Entry MC</label><b>{mc(c.e)}</b><small>at entry</small></div>
        <div><label>Now</label><b className={tone(g)}>{mc(c.c)}</b><small className={tone(g)}>{c.d ? "dead" : pct(g)}</small></div>
        <div><label>Peak</label><b>{mc(peakMc)}</b><small className={tone(p)}>{pct(p)}</small></div>
      </div>
      <div className="ki-foot">
        <span className="ki-chips">
          {tierOf(c.n1) ? <span className={`ki-chip ki-chip-tier t${tierOf(c.n1)}`} title={`${c.n1} tracked wallets bought`}>{tierLabel(c.n1)}</span> : null}
          <span className={`ki-chip ki-chip-src ${c.so}`} title={c.so === "lock" ? "Entered on a high-conf Conf80 lock" : "Entered on 2+ tracked wallet buys"}>via {SOURCE_LABEL[c.so]}</span>
          {c.ds?.length ? <span className="ki-chip ki-chip-ext" title={`${c.dsf ? `Brought into Keel by ${SOURCE_TEXT[c.dsf as SourceLabel] ?? c.dsf}` : "Brought into Keel by a tracked wallet"}. Listed by: ${c.ds.map((x) => SOURCE_TEXT[x as SourceLabel] ?? x).join(", ")}`}>{SOURCE_SHORT[(c.dsf ?? c.ds[0]) as SourceLabel] ?? c.ds[0]}{c.ds.length > 1 ? ` +${c.ds.length - 1}` : ""}</span> : null}
          <SocialBadges paid={c.paid} cto={c.cto} twitterUrl={c.x} />
          {c.lk ? <span className="ki-chip ki-chip-lock">Lock</span> : null}
          {c.d ? <span className="ki-chip ki-chip-dead">Dead</span> : null}
          {c.lo ? <span className="ki-chip ki-chip-log" title="Entry MC above $600K: logged only, not in stats, no alerts">Above $600K · log only</span> : null}
          {c.ap ? <span className="ki-chip ki-chip-ap" title="Entry numbers reconstructed from the nearest stored sample">≈ approx</span> : null}
        </span>
        <Links mint={c.m} />
      </div>
    </article>
  );
}

function StatsTable({ s }: { s: { all: IntelStatBlock; h24: IntelStatBlock; today: IntelStatBlock } }) {
  const cols: [string, IntelStatBlock][] = [["All", s.all], ["24h", s.h24], ["Today", s.today]];
  const row = (label: string, f: (b: IntelStatBlock) => { v: string; t?: number | null }) => (
    <tr key={label}><th scope="row">{label}</th>{cols.map(([k, b]) => { const x = f(b); return <td key={k} className={tone(x.t ?? null).trim()}>{x.v}</td>; })}</tr>
  );
  return (
    <details className="ki-breakdown">
      <summary>Performance breakdown <span>All · 24h · Today</span></summary>
      <div className="ki-breakdown-scroll">
        <table className="ki-table">
          <thead><tr><th /> {cols.map(([k]) => <th key={k} scope="col">{k}</th>)}</tr></thead>
          <tbody>
            {row("Tokens", (b) => ({ v: String(b.total) }))}
            {row("2× win rate (resolved)", (b) => ({ v: b.winRate == null ? "—" : `${b.wins}/${b.scored} · ${plainPct(b.winRate)}` }))}
            {row("Avg gain", (b) => ({ v: pct(b.avgGain), t: b.avgGain }))}
            {row("Median gain", (b) => ({ v: pct(b.medGain), t: b.medGain }))}
            {row("Avg peak", (b) => ({ v: pct(b.avgPeak), t: b.avgPeak }))}
            {row("Median peak", (b) => ({ v: pct(b.medPeak), t: b.medPeak }))}
            {row("Reached 2× (measured)", (b) => ({ v: `${b.hit2x}/${b.measured}${b.rate2x == null ? "" : ` · ${plainPct(b.rate2x)}`}` }))}
            {row("Dead", (b) => ({ v: `${b.dead}` }))}
            {row("Approx entry", (b) => ({ v: `${b.approx}` }))}
            {row("Stale price", (b) => ({ v: `${b.stale}` }))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Sheet({ card, mint, now, onClose }: { card: IntelCard | undefined; mint: string; now: number; onClose: () => void }) {
  const [d, setD] = useState<IntelDetail | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch(`/api/intel/${mint}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((x: IntelDetail) => { if (alive) setD(x); })
      .catch(() => { if (alive) setErr(true); });
    return () => { alive = false; };
  }, [mint]);
  const s = d?.snapshot;
  const g = card ? gainPct(card.e, card.c, card.d) : null;
  const cell = (label: string, v: string) => <div key={label}><label>{label}</label><b>{v}</b></div>;
  const n = (v: number | null | undefined) => (v == null ? "—" : String(Math.round(v)));
  const rate = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 100)}%`);
  return (
    <div className="ki-sheet-wrap" role="dialog" aria-modal="true" aria-label={`${card?.s ?? "Token"} detail`}>
      <div className="ki-scrim" onClick={onClose} />
      <div className="ki-sheet">
        <div className="ki-grab" aria-hidden="true" />
        <header className="ki-sh-head">
          <Logo src={card?.img ?? null} sym={card?.s ?? "?"} />
          <div className="ki-id"><div className="ki-sym">{card?.s ?? mint.slice(0, 6)}</div><div className="ki-name">{card?.n ?? mint}</div></div>
          {card ? <ConfBadge v={card.cf} /> : null}
          <button className="ki-x" onClick={onClose} aria-label="Close">×</button>
        </header>
        {card ? (
          <div className="ki-nums ki-nums-sheet">
            <div><label>Entry MC</label><b>{mc(card.e)}</b></div>
            <div><label>Now</label><b className={tone(g)}>{mc(card.c)}</b><small className={tone(g)}>{card.d ? "dead" : pct(g)}</small></div>
            <div><label>Peak</label><b>{mc(card.e != null ? Math.max(card.e, card.pk ?? 0, card.c ?? 0) : card.pk)}</b><small className={tone(peakGainPct(card.e, card.pk, card.c))}>{pct(peakGainPct(card.e, card.pk, card.c))}</small></div>
          </div>
        ) : null}
        <div className="ki-sh-links"><Links mint={mint} /><span className="ki-mint">{mint.slice(0, 6)}…{mint.slice(-4)}</span></div>
        {err ? <p className="ki-empty">Couldn’t load this token. Close and try again.</p> : !d ? <div className="ki-skel" aria-busy="true" /> : (
          <>
            <section>
              <h3>Frozen at entry <span className="ki-sub-t">{istStamp(Date.parse(d.entryAt))} IST · {d.entryCount} wallets · via {SOURCE_LABEL[d.entrySource]}</span></h3>
              <p className="ki-gate">{d.entrySource === "lock" ? "Entered on a Conf80 lock with conf 85+ and MC of $11K+. Wallet buys are not needed." : "Entered when it first had 2+ real buys, Keel conf 80+ and a fresh MC of $11K+."} Tier now: {tierLabel(card?.n1) ?? "none yet"}.</p>
              {d.approx ? <p className="ki-note">≈ Approximate. {d.approxNote ?? "Reconstructed from the nearest stored sample."}</p> : <p className="ki-note ki-note-ok">Captured live when it became Keel Intel. Never overwritten.</p>}
              <div className="ki-grid">
                {cell("Keel conf", n(s?.conf))}{cell("Safety", n(s?.safety))}{cell("Momentum", n(s?.momentum))}{cell("Flow", n(s?.flow))}
                {cell("MC", mc(s?.mcap))}{cell("Liquidity", mc(s?.liq))}{cell("1h buys / sells", `${n(s?.buys1h)} / ${n(s?.sells1h)}`)}{cell("1h volume", mc(s?.vol1h))}
                {cell("1h change", s?.chg1h == null ? "—" : pct(s.chg1h))}{cell("Smart", n(s?.smart))}{cell("KOL", n(s?.kol))}{cell("Holders", n(s?.holders))}
              </div>
            </section>
            <section>
              <h3>Timeline</h3>
              <ol className="ki-tl">
                {[
                  ...d.events.map((e) => ({ t: Date.parse(e.at), key: `e${e.count}`, tag: `×${e.count}`, mcap: e.mcap, approx: e.approx, note: e.label, entry: false })),
                  { t: Date.parse(d.entryAt), key: "entry", tag: "Entry", mcap: d.entryMcap, approx: d.approx, note: d.entrySource === "lock" ? `lock · conf ${n(s?.conf)}` : `gate passed · conf ${n(s?.conf)}`, entry: true },
                ].sort((a, b) => a.t - b.t || Number(a.entry) - Number(b.entry)).map((x) => (
                  <li key={x.key} className={x.entry ? "ki-tl-entry" : ""}><b>{x.tag}</b><span>{istStamp(x.t)}</span><em>{x.approx ? "≈ " : ""}{mc(x.mcap)}{x.note ? ` · ${x.note}` : ""}</em></li>
                ))}
              </ol>
            </section>
            <section>
              <h3>Wallets <span className="ki-sub-t">first real buy</span></h3>
              <ul className="ki-wl">
                {d.wallets.map((w) => (
                  <li key={w.address}>
                    <div><b>{w.label}</b><small>{w.at ? istStamp(Date.parse(w.at)) : "—"}{w.sol != null ? ` · ${w.sol < 0.01 ? w.sol.toFixed(4) : w.sol.toFixed(2)} SOL` : ""}</small></div>
                    {w.sig ? <a href={solscanTxUrl(w.sig)} target="_blank" rel="noopener noreferrer">tx ↗</a> : null}
                  </li>
                ))}
              </ul>
              <p className="ki-hint">Rename wallets on the <a href="/wallets">Wallets</a> page.</p>
            </section>
            {d.quality ? (
              <section>
                <h3>Quality <span className="ki-sub-t">GMGN{d.quality.at ? ` · ${ago(d.quality.at, now)} ago` : ""} · read-only</span></h3>
                <div className="ki-grid">
                  {cell("Holders", d.quality.holders == null ? "—" : `${Math.round(d.quality.holders)}${d.quality.holdersChgPct == null ? "" : ` (${pct(d.quality.holdersChgPct)})`}`)}
                  {cell("Liquidity", d.quality.liq == null ? "—" : `${mc(d.quality.liq)}${d.quality.liqChgPct == null ? "" : ` (${pct(d.quality.liqChgPct)})`}`)}
                  {cell("1h buys / sells", `${n(d.quality.buys1h)} / ${n(d.quality.sells1h)}`)}
                  {cell("Buy pressure", rate(d.quality.buyPressure))}
                  {cell("Bundler", rate(d.quality.bundler))}{cell("Insider", rate(d.quality.insider))}{cell("Dev hold", rate(d.quality.devHold))}
                  {cell("Top 10", rate(d.quality.top10))}{cell("Rug ratio", rate(d.quality.rug))}{cell("Bot / degen", rate(d.quality.botDegen))}
                  {cell("Snipers", n(d.quality.sniper))}{cell("Smart / KOL", `${n(d.quality.smart)} / ${n(d.quality.kol)}`)}{cell("Serial dev", n(d.quality.serialDev))}
                  {cell("Mint / freeze", `${d.quality.mintRenounced == null ? "—" : d.quality.mintRenounced ? "renounced" : "open"} / ${d.quality.freezeRenounced == null ? "—" : d.quality.freezeRenounced ? "renounced" : "open"}`)}
                </div>
              </section>
            ) : null}
            <section>
              <h3>Live</h3>
              <div className="ki-grid">
                <div className="ki-liveconf"><label>Keel conf now</label><b className={confTone(d.live.conf)}>{n(d.live.conf)}</b><small>entry {n(s?.conf)} stays frozen</small></div>
                {cell("Current MC", mc(d.live.mcap))}{cell("Liquidity", mc(d.live.liq))}
                {cell("Peak MC", mc(d.live.peakMcap))}{cell("Peak at", d.live.peakAt ? istStamp(Date.parse(d.live.peakAt)) : "—")}
                {cell("From peak", card ? pct(drawdownPct(card.e, d.live.peakMcap, d.live.mcap, card.d)) : "—")}
                {cell("Since peak", card && card.e != null && (d.live.peakMcap ?? 0) > card.e && d.live.peakAt ? `${ago(Date.parse(d.live.peakAt), now)} ago` : "at entry")}
                {cell("Updated", d.live.at ? `${ago(Date.parse(d.live.at), now)} ago${marketSourceNote(d.live.source)}` : "—")}{cell("Conf80 lock", d.lock ? `${istStamp(Date.parse(d.lock.at))}${d.lock.relock ? " (re-lock)" : ""}` : "None")}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}

export function IntelApp({ cards, pending = [], now: serverNow, open }: { cards: IntelCard[]; pending?: IntelPending[]; now: number; open: string | null }) {
  const [live, setLive] = useState<Map<string, IntelLiveResponse["rows"][number]>>(new Map());
  const [now, setNow] = useState(serverNow);
  const [updated, setUpdated] = useState<number>(serverNow);
  const [failed, setFailed] = useState(false);
  const [sort, setSort] = useState<Sort>("new");
  const [min, setMin] = useState<IntelListFilter>(2);
  const [view, setView] = useState<"cards" | "table">("cards");
  const [sel, setSel] = useState<string | null>(open);
  const busy = useRef(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (busy.current || document.visibilityState !== "visible") return;
      busy.current = true;
      try {
        const res = await fetch("/api/intel", { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as IntelLiveResponse;
        if (!alive) return;
        setLive(new Map(body.rows.map((r) => [r.m, r])));
        setUpdated(body.now);
        setFailed(false);
      } catch { if (alive) setFailed(true); } finally { busy.current = false; }
    };
    const first = setTimeout(() => void load(), 1_500);
    const poll = setInterval(() => void load(), POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 5_000);
    const vis = () => { if (document.visibilityState === "visible") { setNow(Date.now()); void load(); } };
    document.addEventListener("visibilitychange", vis);
    return () => { alive = false; clearTimeout(first); clearInterval(poll); clearInterval(tick); document.removeEventListener("visibilitychange", vis); };
  }, []);

  const watch = useMemo(() => pending.filter((p) => p.w), [pending]);
  const rest = useMemo(() => pending.filter((p) => !p.w), [pending]);
  const merged = useMemo<IntelCard[]>(() => cards.map((c) => {
    const l = live.get(c.m);
    // Live fields only. Entry, score, flags never move.
    return l ? { ...c, lc: l.lc !== undefined ? l.lc : c.lc, c: l.c, pk: Math.max(c.pk ?? 0, l.pk ?? 0) || null, pt: l.pt ?? c.pt, lq: l.lq, ob: l.ob, n1: l.n1, d: l.d } : c;
  }), [cards, live]);

  const stats = useMemo(() => intelStats(merged, now), [merged, now]);
  const shown = useMemo(() => {
    const list = filterIntelRows(merged, min, false);
    const key = (c: IntelCard) => sort === "gain" ? gainPct(c.e, c.c, c.d) : sort === "peak" ? peakGainPct(c.e, c.pk, c.c) : c.at;
    return [...list].sort((a, b) => (key(b) ?? -Infinity) - (key(a) ?? -Infinity));
  }, [merged, sort, min]);

  const logOnly = useMemo(() => filterIntelRows(merged, min, true).sort((a, b) => b.at - a.at), [merged, min]);
  const openSheet = useCallback((m: string) => { setSel(m); history.replaceState(null, "", `/intel?m=${m}`); }, []);
  const closeSheet = useCallback(() => { setSel(null); history.replaceState(null, "", "/intel"); }, []);
  useEffect(() => {
    if (!sel) return;
    document.documentElement.classList.add("ki-lock");
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") closeSheet(); };
    window.addEventListener("keydown", esc);
    return () => { document.documentElement.classList.remove("ki-lock"); window.removeEventListener("keydown", esc); };
  }, [sel, closeSheet]);

  const a = stats.all;
  const secs = Math.max(0, Math.round((now - updated) / 1000));
  return (
    <div className="ki-root">
      <div className="ki-wrap">
        <header className="ki-head">
          <div>
            <h1>Keel Intel</h1>
            <p>Signals from multiple tracked wallets or a qualifying Conf80 lock. Entry is frozen at the Intel alert.</p>
          </div>
          <AppNav current="intel" />
        </header>

        <section className="ki-stats" aria-label="Stats">
          <div className="ki-hero">
            <div className="ki-hero-main">
              <label>2× win rate (resolved)</label>
              <b className={a.winRate == null ? "" : a.winRate >= 50 ? " up" : " dn"}>{a.winRate == null ? "—" : plainPct(a.winRate)}</b>
              <small>{a.wins} of {a.scored} reached 2× · unresolved signals excluded{stats.logOnly > 0 ? ` · ${stats.logOnly} above $600K logged, not counted` : ""}</small>
              <div className="ki-bar" aria-hidden="true"><i style={{ width: `${a.winRate ?? 0}%` }} /></div>
            </div>
            <div><label>Tokens</label><b>{a.total}</b></div>
            <div><label>Reached 2× (measured)</label><b>{a.hit2x}/{a.measured}</b></div>
            <div><label>Median gain</label><b className={tone(a.medGain)}>{pct(a.medGain)}</b></div>
            <div><label>Median peak</label><b className={tone(a.medPeak)}>{pct(a.medPeak)}</b></div>
          </div>
          <StatsTable s={stats} />
        </section>

        <div className="ki-controls">
          <div className="ki-seg" role="group" aria-label="View">
            {(["cards", "table"] as const).map((k) => (
              <button key={k} className={view === k ? "on" : ""} aria-pressed={view === k} onClick={() => setView(k)}>{k === "cards" ? "Cards" : "Table"}</button>
            ))}
          </div>
          {view === "cards" ? (
            <div className="ki-seg" role="group" aria-label="Sort">
              {(["new", "gain", "peak"] as const).map((k) => (
                <button key={k} className={sort === k ? "on" : ""} aria-pressed={sort === k} onClick={() => setSort(k)}>{k === "new" ? "Newest" : k === "gain" ? "Gain" : "Peak"}</button>
              ))}
            </div>
          ) : null}
          <div className="ki-seg" role="group" aria-label="Minimum wallets">
            {([2, 3, 4] as const).map((k) => (
              <button key={k} className={min === k ? "on" : ""} aria-pressed={min === k} onClick={() => setMin(k)}>{k}+</button>
            ))}
            <button className={min === "keel" ? "on" : ""} aria-pressed={min === "keel"} onClick={() => setMin("keel")}>Keel</button>
          </div>
        </div>
        <div className="ki-live"><i className={failed ? "bad" : ""} />{failed ? "Live update failed, retrying" : `Live · updated ${secs}s ago`} · IST</div>

        {shown.length === 0 ? (
          <p className="ki-empty">{merged.length === 0 ? "No Keel Intel yet. A token appears here when 2+ tracked wallets really bought it, Keel conf is 80+ and its fresh MC is $11K to $600K." : min === "keel" ? "No Keel lock tokens yet." : `No token with ${min}+ wallets yet.`}</p>
        ) : (
          view === "table" ? <IntelTable rows={shown} now={now} onOpen={openSheet} /> : <div className="ki-list">{shown.map((c) => <Card key={c.m} c={c} now={now} onOpen={openSheet} />)}</div>
        )}
        {logOnly.length > 0 ? (
          <details className="ki-pend ki-logonly">
            <summary>Above $600K, log only <b>{logOnly.length}</b></summary>
            <p>Entry MC above $600K. Logged for tracking only: left out of the win rate, stats and P&amp;L, and no alerts are sent.</p>
            {view === "table" ? <IntelTable rows={logOnly} now={now} onOpen={openSheet} /> : <div className="ki-list">{logOnly.map((c) => <Card key={c.m} c={c} now={now} onOpen={openSheet} />)}</div>}
          </details>
        ) : null}
        {pending.length > 0 ? (
          <details className="ki-pend" open={watch.length > 0}>
            <summary>Watch &amp; pending <b>{pending.length}</b></summary>
            {watch.length > 0 ? (
              <>
                <h4 className="ki-pend-h">Watch 70-79 <b>{watch.length}</b></h4>
                <p>2+ real buys, conf 70-79. Re-scored on every live tick. Enters and alerts the first time conf reaches 80 with a fresh MC of $11K+.</p>
                <ul>{watch.map((p) => <PendRow key={p.m} p={p} now={now} />)}</ul>
              </>
            ) : null}
            {rest.length > 0 ? (
              <>
                <h4 className="ki-pend-h">Below 70 <b>{rest.length}</b></h4>
                <p>2+ real buys, but conf is under 70 (or the MC is not fresh yet). They move up to watch at 70.</p>
                <ul>{rest.map((p) => <PendRow key={p.m} p={p} now={now} />)}</ul>
              </>
            ) : null}
          </details>
        ) : null}
      </div>
      {sel ? <Sheet key={sel} card={merged.find((c) => c.m === sel)} mint={sel} now={now} onClose={closeSheet} /> : null}
    </div>
  );
}

