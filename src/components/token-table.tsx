"use client";
import { TokenReturn } from "@/components/token-return";
import { overlayRows, agoShort } from "@/lib/live/overlay";
import { useLive } from "@/components/use-live";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Copy, ExternalLink, RefreshCw, Search, X } from "lucide-react";
import { compactUsd, fmtAge, fmtTime, shortAddress, signedPct } from "@/lib/format";
import { tagsFor } from "@/lib/gmgn/scores";
import type { WalletLists } from "@/lib/gmgn/wallets";
import { MCAP_BANDS, type McapBand } from "@/lib/market-bands";
import type { TokenTable as TableData } from "@/lib/tokens/table";
import { AppNav } from "@/components/app-nav";
import { LifePills, LifeThesis } from "@/components/lifecycle-pills";
import { SOURCE_SHORT, SOURCE_TEXT } from "@/lib/sources/labels";
import {
  BAD_LABELS, BAND_LABELS, DEFAULT_FILTERS, GOOD_LABELS, LABEL_KEYS, LABEL_TEXT, SOURCE_FILTER_LABELS, LOCK_MC_BANDS, SORT_LABEL,
  ARCHETYPE_FILTERS, STAGE_FILTERS, alertStatusOf, entryLockMc, filterRows, fmtMinutes, inLockMcBand, lockMcBandCounts, lockOverviewOf, parseAmount, sortRows,
  type ArchetypeFilter, type Filters, type LabelKey, type LockMcBandKey, type LookupResponse, type SortKey, type StageFilter, type StatusFilter, type TokenRow,
} from "@/lib/tokens/view";

type WalletFocus = { mint: string; kind: "sm" | "kol" };
const WalletFocusCtx = createContext<(v: WalletFocus) => void>(() => undefined);

const PAGE = 50;
const REFRESH_MS = 120_000;
const tone = (n: number | null | undefined) => (n == null ? "" : n > 0 ? "pos" : n < 0 ? "neg" : "");
const scoreTone = (n: number | null) => (n == null ? "" : n >= 65 ? "pos" : n < 40 ? "neg" : "mid");
const confTone = (n: number | null) => (n == null ? "" : n >= 80 ? "pos" : n < 60 ? "neg" : "mid");
const gmgnUrl = (mint: string) => `https://gmgn.ai/sol/token/${mint}`;
const fmtNum = (n: number | null) => (n == null ? "—" : Math.round(n).toLocaleString("en-US"));
const fmtDd = (n: number | null) => (n == null ? "—" : n < 0.05 ? "at peak" : `−${n.toFixed(1)}%`);
const fmtDelta = (n: number | null) => (n == null ? "" : n === 0 ? "±0" : n > 0 ? `+${n}` : String(n));

export function TokenTable() {
  const [data, setData] = useState<TableData | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/tokens", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setData(await res.json());
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);
  const live = useLive("board", 30_000);
  const shown = useMemo(() => (data ? { ...data, rows: overlayRows(data.rows, live.rows) } : null), [data, live.rows]);
  const newestPrice = shown ? shown.rows.reduce((m, r) => Math.max(m, r.priceAt ?? 0), 0) || null : null;
  return (
    <div className="k-page">
      <header className="k-head">
        <div>
          <div className="k-brand">Keel</div>
          <h1>Tracked tokens</h1>
          <p className="k-sub">Conf80 locks the first time confidence goes above 80. Read-only, no trades. Prices live · newest {agoShort(newestPrice, live.now)}.</p>
        </div>
        <AppNav current="tokens">
        <button className="k-btn" disabled={loading} onClick={() => void load()} aria-label="Refresh">
          <RefreshCw size={15} className={loading ? "k-spin" : ""} />
          <span>{data ? fmtTime(data.generatedAt).split(", ")[1] : "Refresh"}</span>
        </button>
        </AppNav>
      </header>
      <WalletHost>
        <Lookup />
        {error && <div className="k-note" role="alert">Couldn’t load tokens.{data ? " Showing the last data received." : ""}</div>}
        {shown ? <Content d={shown} /> : <div className="k-empty">{error ? "Data unavailable" : "Loading…"}</div>}
      </WalletHost>
    </div>
  );
}

/* ---------------- Lookup ---------------- */

function Lookup() {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<LookupResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const mint = text.trim();
    if (!mint || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch(`/api/lookup?mint=${encodeURIComponent(mint)}`, { cache: "no-store" });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || `Lookup failed (${r.status})`);
      setRes(body as LookupResponse);
    } catch (error) {
      setRes(null);
      setErr(error instanceof Error ? error.message : "Lookup failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="k-lookup">
      <form onSubmit={run} className="k-lookup-form">
        <Search size={16} className="k-lookup-icon" />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Paste a mint address"
          spellCheck={false}
          autoComplete="off"
          aria-label="Token address"
        />
        <button className="k-btn k-primary" disabled={busy || !text.trim()}>{busy ? "Scoring…" : "Check"}</button>
      </form>
      {err && <div className="k-note" role="alert">{err}</div>}
      {res && <LookupCard r={res} onClose={() => setRes(null)} />}
    </section>
  );
}

function LookupCard({ r, onClose }: { r: LookupResponse; onClose: () => void }) {
  const row = r.row;
  const groups: [string, LookupResponse["gates"]][] = [
    ["Hard gates", r.gates.filter((g) => g.kind === "hard")],
    ["Promotion (T15)", r.gates.filter((g) => g.kind === "promote")],
    ["T5 signals", r.gates.filter((g) => g.kind === "signal")],
    ["Lock", r.gates.filter((g) => g.kind === "lock")],
  ];
  return (
    <div className="k-lcard">
      <div className="k-lcard-top">
        <TokenCell r={row} />
        <div className="k-lcard-tags">
          {r.source === "db"
            ? <span className="k-src db">In DB · tracked</span>
            : <span className="k-src live">Scored live · not in DB{r.cached ? " · cached" : ""}</span>}
          <button className="k-copy" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
      </div>
      <div className="k-lcard-score">
        <div><span>Confidence</span><b className={confTone(row.confidence)}>{row.confidence ?? "—"}</b>{row.confDelta != null && <em className={tone(row.confDelta)}>{fmtDelta(row.confDelta)} 1h</em>}</div>
        <div><span>Safety · Mom · Flow</span><Scores r={row} /></div>
        <div><span>MC</span><b>{compactUsd(row.mcapUsd)}</b></div>
        <div><span>Price</span><b>{compactUsd(row.priceUsd)}</b></div>
        <div><span>Liquidity</span><b>{compactUsd(row.liqUsd)}</b></div>
        <div><span>Holders</span><b>{fmtNum(row.holders)}</b></div>
        <div><span>Age</span><b>{row.createdAt ? fmtAge(row.createdAt) : "—"}</b></div>
        {r.source === "db" && <div><span>Gain · Peak · DD</span><b><span className={tone(row.gainPct)}>{signedPct(row.gainPct)}</span> · <span className={tone(row.peakGainPct)}>{signedPct(row.peakGainPct)}</span> · {fmtDd(row.drawdownPct)}</b></div>}
      </div>
      <Tags r={row} />
      {row.lock && <LockLine r={row} />}
      <div className="k-gates">
        {groups.filter(([, list]) => list.length).map(([title, list]) => (
          <div key={title} className="k-gate-group">
            <div className="k-gate-title">{title}</div>
            {list.map((g) => (
              <div key={g.key} className="k-gate">
                <span className={`k-dot ${g.pass == null ? "unk" : g.pass ? "ok" : "bad"}`}>{g.pass == null ? "?" : g.pass ? "✓" : "✕"}</span>
                <span>{g.label}</span>
                <span className="k-dim">{g.detail}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
      {(r.reasons.length > 0 || r.notes.length > 0) && (
        <div className="k-dim k-lnotes">
          {r.reasons.length > 0 && <div>Why: {r.reasons.join(" · ")}</div>}
          {r.notes.map((n) => <div key={n}>{n}</div>)}
          <div>Checked {fmtTime(r.observedAt)}</div>
        </div>
      )}
    </div>
  );
}

/* ---------------- Table ---------------- */

type RangeText = { min: string; max: string };
type LabelState = Partial<Record<LabelKey, "only" | "hide">>;

function toRange(t: RangeText, scale = 1) {
  const a = parseAmount(t.min), b = parseAmount(t.max);
  return { min: a == null || Number.isNaN(a) ? null : a * scale, max: b == null || Number.isNaN(b) ? null : b * scale, bad: Number.isNaN(a as number) || Number.isNaN(b as number) };
}

const COLS: { key: SortKey | null; label: string; title?: string }[] = [
  { key: null, label: "Token" },
  { key: "age", label: "Age" },
  { key: "confidence", label: "Conf", title: "Confidence now and change vs ~1h ago" },
  { key: "safety", label: "S · M · F", title: "Safety · Momentum · Flow (GMGN, sort by Safety)" },
  { key: "mcap", label: "MC now" },
  { key: "entryMcap", label: "MC entry" },
  { key: "price", label: "Price" },
  { key: "liq", label: "Liq" },
  { key: "holders", label: "Holders" },
  { key: "gain", label: "Gain since entry" },
  { key: "peak", label: "Peak since entry" },
  { key: "drawdown", label: "DD" },
  { key: "lockGain", label: "Conf80 lock", title: "Locked first time conf > 80: gain / peak since lock" },
  { key: null, label: "Labels" },
];


const MULTI_MINS = [2, 3, 4];

const STATUS_OPTS: { key: StatusFilter; label: string }[] = [
  { key: "all", label: "All status" },
  { key: "watching", label: "Watching" },
  { key: "archived", label: "Archived" },
  { key: "other", label: "Other" },
];

type FilterState = {
  query: string;
  conf: RangeText;
  mc: RangeText;
  dd: RangeText;
  labels: LabelState;
  band: McapBand | null;
  status: StatusFilter;
  sort: { key: SortKey; dir: "asc" | "desc" };
  lockMc: LockMcBandKey;
  archetype: ArchetypeFilter;
  stage: StageFilter;
  aPlusOnly: boolean;
  /** Multi Intel only, min distinct tracked wallets (null = off). */
  multiMin: number | null;
};

function defaultFilterState(): FilterState {
  return { query: "", conf: { min: "", max: "" }, mc: { min: "", max: "" }, dd: { min: "", max: "" }, labels: { locked: "only" }, band: null, status: "all", sort: { key: "confidence", dir: "desc" }, lockMc: "all", archetype: "all", stage: "all", aPlusOnly: false, multiMin: null };
}

function readFilterState(): FilterState {
  const d = defaultFilterState();
  if (typeof window === "undefined") return d;
  const p = new URLSearchParams(window.location.search);
  d.query = p.get("q") ?? "";
  d.conf = { min: p.get("cmin") ?? "", max: p.get("cmax") ?? "" };
  d.mc = { min: p.get("mcmin") ?? "", max: p.get("mcmax") ?? "" };
  d.dd = { min: p.get("ddmin") ?? "", max: p.get("ddmax") ?? "" };
  const band = p.get("band");
  if (band && MCAP_BANDS.some((b) => b.key === band)) d.band = band as McapBand;
  const status = p.get("status");
  if (status === "watching" || status === "archived" || status === "other" || status === "all") d.status = status;
  const sort = p.get("sort");
  if (sort && sort in SORT_LABEL) d.sort.key = sort as SortKey;
  const dir = p.get("dir");
  if (dir === "asc" || dir === "desc") d.sort.dir = dir;
  const mcband = p.get("mcband");
  if (mcband && LOCK_MC_BANDS.some((b) => b.key === mcband)) d.lockMc = mcband as LockMcBandKey;
  const arch = p.get("arch");
  if (arch && ARCHETYPE_FILTERS.some((a) => a.key === arch)) d.archetype = arch as ArchetypeFilter;
  const stage = p.get("stage");
  if (stage && STAGE_FILTERS.some((s) => s.key === stage)) d.stage = stage as StageFilter;
  d.aPlusOnly = p.get("aplus") === "1";
  const multi = Number(p.get("multi"));
  if (MULTI_MINS.includes(multi)) d.multiMin = multi;
  const onlyRaw = p.get("only");
  const hideRaw = p.get("hide");
  const view = p.get("view");
  if (view === "all" && onlyRaw == null) d.labels = {};
  if (onlyRaw != null) {
    d.labels = {};
    for (const k of onlyRaw.split(",")) {
      if ((LABEL_KEYS as readonly string[]).includes(k)) d.labels[k as LabelKey] = "only";
    }
  }
  for (const k of (hideRaw ?? "").split(",")) {
    if ((LABEL_KEYS as readonly string[]).includes(k)) d.labels[k as LabelKey] = "hide";
  }
  // A saved Multi Intel URL should actually show those tokens (same as tapping the chip).
  if (d.multiMin != null) {
    delete d.labels.locked;
    d.lockMc = "all";
    d.band = null;
    d.aPlusOnly = false;
  }
  return d;
}

function writeFilterUrl(s: FilterState) {
  if (typeof window === "undefined") return;
  const p = new URLSearchParams();
  if (s.query) p.set("q", s.query);
  if (s.conf.min) p.set("cmin", s.conf.min);
  if (s.conf.max) p.set("cmax", s.conf.max);
  if (s.mc.min) p.set("mcmin", s.mc.min);
  if (s.mc.max) p.set("mcmax", s.mc.max);
  if (s.dd.min) p.set("ddmin", s.dd.min);
  if (s.dd.max) p.set("ddmax", s.dd.max);
  if (s.band) p.set("band", s.band);
  if (s.status !== "all") p.set("status", s.status);
  if (s.sort.key !== "confidence") p.set("sort", s.sort.key);
  if (s.sort.dir !== "desc") p.set("dir", s.sort.dir);
  if (s.lockMc !== "all") p.set("mcband", s.lockMc);
  if (s.archetype !== "all") p.set("arch", s.archetype);
  if (s.stage !== "all") p.set("stage", s.stage);
  if (s.aPlusOnly) p.set("aplus", "1");
  if (s.multiMin != null) p.set("multi", String(s.multiMin));
  const only = (Object.keys(s.labels) as LabelKey[]).filter((k) => s.labels[k] === "only");
  const hide = (Object.keys(s.labels) as LabelKey[]).filter((k) => s.labels[k] === "hide");
  if (only.length) p.set("only", only.join(","));
  else p.set("view", "all");
  if (hide.length) p.set("hide", hide.join(","));
  const qs = p.toString();
  const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  const cur = `${window.location.pathname}${window.location.search}`;
  if (cur !== next) window.history.replaceState(null, "", next);
}

function filterKey(f: Filters): string {
  return JSON.stringify({
    query: f.query,
    confidence: f.confidence,
    mc: f.mc,
    drawdown: f.drawdown,
    band: f.band,
    status: f.status,
    only: f.only,
    hide: f.hide,
    lockMc: f.lockMc ?? "all",
    archetype: f.archetype ?? "all",
    stage: f.stage ?? "all",
    aPlusOnly: f.aPlusOnly === true,
    multiMin: f.multiMin ?? null,
  });
}

function Content({ d }: { d: TableData }) {
  const [query, setQuery] = useState("");
  const [conf, setConf] = useState<RangeText>({ min: "", max: "" });
  const [mc, setMc] = useState<RangeText>({ min: "", max: "" });
  const [dd, setDd] = useState<RangeText>({ min: "", max: "" });
  const [labels, setLabels] = useState<LabelState>({ locked: "only" });
  const [band, setBand] = useState<McapBand | null>(null);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "confidence", dir: "desc" });
  const [lockMc, setLockMc] = useState<LockMcBandKey>("all");
  const [archetype, setArchetype] = useState<ArchetypeFilter>("all");
  const [stage, setStage] = useState<StageFilter>("all");
  const [aPlusOnly, setAPlusOnly] = useState(false);
  const [multiMin, setMultiMin] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const s = readFilterState();
    setQuery(s.query);
    setConf(s.conf);
    setMc(s.mc);
    setDd(s.dd);
    setLabels(s.labels);
    setBand(s.band);
    setStatus(s.status);
    setSort(s.sort);
    setLockMc(s.lockMc);
    setArchetype(s.archetype);
    setStage(s.stage);
    setAPlusOnly(s.aPlusOnly);
    setMultiMin(s.multiMin);
    setReady(true);
  }, []);

  const confR = toRange(conf), mcR = toRange(mc), ddR = toRange(dd);
  const filters: Filters = {
    query,
    confidence: { min: confR.min, max: confR.max },
    mc: { min: mcR.min, max: mcR.max },
    drawdown: { min: ddR.min, max: ddR.max },
    band,
    status,
    only: (Object.keys(labels) as LabelKey[]).filter((k) => labels[k] === "only"),
    hide: (Object.keys(labels) as LabelKey[]).filter((k) => labels[k] === "hide"),
    lockMc,
    archetype,
    stage,
    aPlusOnly,
    multiMin,
  };
  const key = filterKey(filters);
  const rows = useMemo(() => sortRows(filterRows(d.rows, JSON.parse(key) as Filters), sort.key, sort.dir), [d.rows, key, sort]);
  const sig = `${key}|${sort.key}|${sort.dir}`;
  const [paging, setPaging] = useState({ sig, n: PAGE });
  const shown = paging.sig === sig ? paging.n : PAGE;
  const page = rows.slice(0, shown);
  const active = key !== filterKey(DEFAULT_FILTERS);
  useEffect(() => {
    if (!ready) return;
    writeFilterUrl({ query, conf, mc, dd, labels, band, status, sort, lockMc, archetype, stage, aPlusOnly, multiMin });
  }, [ready, query, conf, mc, dd, labels, band, status, sort, lockMc, archetype, stage, aPlusOnly, multiMin]);


  const cycle = (k: LabelKey) => {
    const good = GOOD_LABELS.includes(k) || BAND_LABELS.includes(k) || SOURCE_FILTER_LABELS.includes(k);
    const order: (undefined | "only" | "hide")[] = good ? [undefined, "only", "hide"] : [undefined, "hide", "only"];
    setLabels((s) => ({ ...s, [k]: order[(order.indexOf(s[k]) + 1) % 3] }));
  };
  const reset = () => { setQuery(""); setConf({ min: "", max: "" }); setMc({ min: "", max: "" }); setDd({ min: "", max: "" }); setLabels({ locked: "only" }); setBand(null); setStatus("all"); setLockMc("all"); setArchetype("all"); setStage("all"); setAPlusOnly(false); setMultiMin(null); };
  // Multi Intel tokens are often not locked: turning the filter on switches to the all-tokens view (the view buttons still override).
  const pickMulti = (n: number | null) => {
    setMultiMin(n);
    if (n != null) {
      // Multi Intel is its own view: drop Conf80-locked, entry-MC bands and A+ so the 26 (etc.) actually appear.
      setLabels((cur) => { const next = { ...cur }; delete next.locked; return next; });
      setLockMc("all");
      setBand(null);
      setAPlusOnly(false);
    }
  };
  const clickSort = (k: SortKey) => setSort((s) => (s.key === k ? { key: k, dir: s.dir === "desc" ? "asc" : "desc" } : { key: k, dir: "desc" }));
  const s = d.stats;
  const lockedView = labels.locked === "only";
  const lockedRows = useMemo(() => d.rows.filter((r) => r.lock), [d.rows]);
  const mcCounts = useMemo(() => lockMcBandCounts(d.rows), [d.rows]);
  const ov = useMemo(() => {
    const inBand = lockMc === "all" ? lockedRows : lockedRows.filter((r) => inLockMcBand(entryLockMc(r), lockMc));
    return lockOverviewOf(aPlusOnly ? inBand.filter((r) => r.lock?.aPlusAtLock) : inBand);
  }, [lockedRows, lockMc, aPlusOnly]);
  const aPlusCount = useMemo(() => {
    const inBand = lockMc === "all" ? lockedRows : lockedRows.filter((r) => inLockMcBand(entryLockMc(r), lockMc));
    return inBand.filter((r) => r.lock?.aPlusAtLock && !r.lock?.relock).length;
  }, [lockedRows, lockMc]);
  const multiRows = useMemo(() => d.rows.filter((r) => r.multi).sort((a, b) => (b.multi?.wallets ?? 0) - (a.multi?.wallets ?? 0) || Date.parse(b.multi?.lastBuyAt ?? "") - Date.parse(a.multi?.lastBuyAt ?? "")), [d.rows]);
  const readyRows = useMemo(() => d.rows.filter((r) => !r.lock && r.ready?.passing).sort((a, b) => (b.ready?.mcapUsd ?? 0) - (a.ready?.mcapUsd ?? 0)), [d.rows]);
  const bandLabel = LOCK_MC_BANDS.find((b) => b.key === lockMc)?.label ?? "All";

  return (
    <>
      <LockOverviewPanel
        ov={ov}
        lockMc={lockMc}
        counts={mcCounts}
        aPlusOnly={aPlusOnly}
        aPlusCount={aPlusCount}
        tracked={d.rows.length}
        lockedView={lockedView}
        onLocked={() => setLabels((cur) => ({ ...cur, locked: "only" }))}
        onBand={(k) => { setLockMc(k); setAPlusOnly(false); }}
        onAPlus={(on) => {
          setAPlusOnly(on);
          if (on) setLabels((cur) => ({ ...cur, locked: "only" }));
        }}
      />

      <section className="k-filters">
        <div className="k-seg k-view" role="group" aria-label="Token view">
          <button type="button" aria-pressed={lockedView} onClick={() => setLabels((cur) => ({ ...cur, locked: "only" }))}>
            Conf80 locked ({s.count})
          </button>
          <button type="button" aria-pressed={!lockedView} onClick={() => setLabels((cur) => { const next = { ...cur }; delete next.locked; return next; })}>
            All tokens ({d.rows.length})
          </button>
        </div>
        <div className="k-frow k-multi-row" role="group" aria-label="Multi Intel filter">
          <button type="button" className={`k-chip k-multi ${multiMin != null ? "only" : ""}`} aria-pressed={multiMin != null} onClick={() => pickMulti(multiMin != null ? null : 2)}
            title="Tokens that 2+ of your tracked wallets bought (sells ignored)">
            🧠 Multi Intel only ({multiRows.length})
          </button>
          {MULTI_MINS.map((n) => (
            <button key={n} type="button" className={`k-chip ${multiMin === n ? "only" : ""}`} aria-pressed={multiMin === n} onClick={() => pickMulti(multiMin === n ? null : n)} title={`${n} or more distinct tracked wallets bought`}>
              {n}+ wallets
            </button>
          ))}
        </div>
        {multiRows.length ? (
          <p className="k-sub k-multi-strip">
            <b>Multi Intel</b> ({multiRows.length} token{multiRows.length === 1 ? "" : "s"}, {multiRows.filter((r) => r.lock).length} locked):{" "}
            {multiRows.slice(0, 12).map((r, n) => (
              <span key={r.mint}>{n ? " · " : ""}<a className="k-link" href={`/tokens/${r.mint}`} title={r.multi?.labels.join(", ")}>{r.symbol ?? r.mint.slice(0, 4)}</a> ×{r.multi?.wallets}</span>
            ))}
            {multiRows.length > 12 ? <span className="k-dim"> · +{multiRows.length - 12} more</span> : null}
          </p>
        ) : null}
        {readyRows.length ? (
          <p className="k-sub k-ready-strip">
            Ready, waiting for $11K ({readyRows.length}):{" "}
            {readyRows.map((r, n) => (
              <span key={r.mint}>{n ? " · " : ""}<a className="k-link" href={`/tokens/${r.mint}`}>{r.symbol ?? r.mint.slice(0, 4)}</a> {r.ready?.mcapUsd != null ? compactUsd(r.ready.mcapUsd) : "MC ?"}</span>
            ))}
            <span className="k-dim"> · rechecked every tick, locks at $11K if the other checks still pass</span>
          </p>
        ) : null}
        <div className="k-frow">
          <label className="k-search">
            <Search size={14} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, ticker or address" aria-label="Filter" />
          </label>
          <button className="k-btn k-only-m" onClick={() => setOpen((o) => !o)} aria-expanded={open}>Filters{active ? " •" : ""}</button>
        </div>
        <div className={`k-fbody ${open ? "open" : ""}`}>
          <RangeField label="Confidence" unit="0–100" v={conf} set={setConf} bad={confR.bad} />
          <RangeField label="Market cap" unit="e.g. 50k, 1.2m" v={mc} set={setMc} bad={mcR.bad} />
          <RangeField label="Drawdown from peak" unit="% below peak" v={dd} set={setDd} bad={ddR.bad} />
          <div className="k-chips" role="group" aria-label="Status and presets">
            {STATUS_OPTS.map((s) => (
              <button key={s.key} className={`k-chip ${status === s.key ? "only" : ""}`} aria-pressed={status === s.key} onClick={() => setStatus(s.key)}>
                {s.label}
              </button>
            ))}
            <button
              className={`k-chip ${confR.min === 80 && confR.max == null ? "only" : ""}`}
              aria-pressed={confR.min === 80 && confR.max == null}
              onClick={() => setConf((c) => (c.min === "80" && !c.max ? { min: "", max: "" } : { min: "80", max: "" }))}
            >
              Conf ≥ 80 now
            </button>
          </div>
          <div className="k-chips k-bands" role="group" aria-label="Market cap band">
            {MCAP_BANDS.map((b) => (
              <button key={b.key} className={`k-chip ${band === b.key ? "only" : ""}`} aria-pressed={band === b.key} onClick={() => setBand((cur) => cur === b.key ? null : b.key)}>
                {b.label}
              </button>
            ))}
          </div>
          <div className="k-filt-group">
            <span className="k-filt-lab">Archetype</span>
            <div className="k-chips" role="group" aria-label="Archetype">
              {ARCHETYPE_FILTERS.map((a) => (
                <button key={a.key} type="button" className={`k-chip ${archetype === a.key ? "only" : ""}`} aria-pressed={archetype === a.key} onClick={() => setArchetype(a.key)}>
                  {a.label}
                </button>
              ))}
            </div>
          </div>
          <div className="k-filt-group">
            <span className="k-filt-lab">Lifecycle stage</span>
            <div className="k-chips" role="group" aria-label="Lifecycle stage">
              {STAGE_FILTERS.map((s) => (
                <button key={s.key} type="button" className={`k-chip ${stage === s.key ? "only" : ""}`} aria-pressed={stage === s.key} onClick={() => setStage(s.key)}>
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <div className="k-chips" role="group" aria-label="Labels">
            {[...GOOD_LABELS, ...BAND_LABELS, ...BAD_LABELS, ...SOURCE_FILTER_LABELS].map((k) => (
              <button key={k} className={`k-chip ${labels[k] ?? ""}`} onClick={() => cycle(k)} title="Click to cycle: only / hide / off">
                {labels[k] === "only" ? "✓ " : labels[k] === "hide" ? "✕ " : ""}{LABEL_TEXT[k]}
              </button>
            ))}
          </div>
        </div>
        <div className="k-frow k-meta">
          <span className="k-dim">Showing {rows.length} of {d.rows.length}{lockedView ? " · Conf80 locked" : " · all tokens"}{aPlusOnly ? " · A+ at lock" : ""}{multiMin != null ? ` · Multi Intel ${multiMin}+ wallets` : ""}{lockMc !== "all" ? ` · ${bandLabel}` : ""}{confR.min == null && confR.max == null ? "" : ` · conf now ${confR.min ?? "0"}–${confR.max ?? "∞"}`}{status !== "all" ? ` · ${status}` : ""}{band ? ` · ${MCAP_BANDS.find((b) => b.key === band)?.label}` : ""}{archetype !== "all" ? ` · ${ARCHETYPE_FILTERS.find((a) => a.key === archetype)?.label}` : ""}{stage !== "all" ? ` · ${STAGE_FILTERS.find((s) => s.key === stage)?.label}` : ""} · max MC $50M</span>
          {multiMin != null && rows.length !== multiRows.length ? (
            <span className="k-dim"> · {multiRows.length} total, {rows.length} matching your filters · <button type="button" className="k-link" onClick={() => { setQuery(""); setConf({ min: "", max: "" }); setMc({ min: "", max: "" }); setDd({ min: "", max: "" }); setBand(null); setStatus("all"); setLockMc("all"); setArchetype("all"); setStage("all"); setAPlusOnly(false); setLabels({}); }}>clear filters</button></span>
          ) : null}
          <div className="k-frow-r">
            <label className="k-sort k-only-m">
              <select value={sort.key} onChange={(e) => setSort({ key: e.target.value as SortKey, dir: "desc" })} aria-label="Sort by">
                {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => <option key={k} value={k}>{SORT_LABEL[k]}</option>)}
              </select>
              <button className="k-btn k-icon" onClick={() => setSort((x) => ({ ...x, dir: x.dir === "desc" ? "asc" : "desc" }))} aria-label="Toggle sort direction">
                {sort.dir === "desc" ? <ArrowDown size={14} /> : <ArrowUp size={14} />}
              </button>
            </label>
            {active && <button className="k-link" onClick={reset}>Reset filters</button>}
          </div>
        </div>
      </section>

      {rows.length === 0 ? (
        <div className="k-empty">{lockedView ? "No Conf80 locked tokens yet. Tap All tokens to see everything being tracked." : "No tokens match these filters."}</div>
      ) : (
        <>
          <div className="k-table-wrap">
            <table className="k-table">
              <thead>
                <tr>
                  {COLS.map((c) => (
                    <th key={c.label} title={c.title} className={c.key ? "k-sortable" : ""} aria-sort={c.key && sort.key === c.key ? (sort.dir === "desc" ? "descending" : "ascending") : undefined}>
                      {c.key ? (
                        <button onClick={() => clickSort(c.key!)}>
                          {c.label}
                          {sort.key === c.key && (sort.dir === "desc" ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
                        </button>
                      ) : c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {page.map((r) => (
                  <tr key={r.mint}>
                    <td className="k-sticky"><TokenCell r={r} /></td>
                    <td>{r.createdAt ? fmtAge(r.createdAt) : "—"}<div className="k-dim">{r.launchpad ?? ""}</div></td>
                    <td><Conf r={r} /></td>
                    <td><Scores r={r} /></td>
                    <td>{compactUsd(r.mcapUsd)}</td>
                    <td>{compactUsd(r.entryMcapUsd)}</td>
                    <td>{compactUsd(r.priceUsd)}</td>
                    <td>{compactUsd(r.liqUsd)}</td>
                    <td>{fmtNum(r.holders)}</td>
                    <td><TokenReturn value={r.gainPct} baseline="tracked entry" className={tone(r.gainPct)} /></td>
                    <td><TokenReturn value={r.peakGainPct} baseline="tracked entry" peak className={tone(r.peakGainPct)} /></td>
                    <td className={r.drawdownPct != null && r.drawdownPct >= 50 ? "neg" : ""}>{fmtDd(r.drawdownPct)}</td>
                    <td>{r.lock ? <LockCell r={r} /> : <span className="k-dim">—</span>}</td>
                    <td className="k-wrap"><Tags r={r} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="k-cards">
            {page.map((r) => (
              <li key={r.mint} className="k-card k-tcard">
                <div className="k-card-top">
                  <TokenCell r={r} actions={false} pills={false} />
                  <Conf r={r} big />
                </div>
                <LifePills life={r.lifecycle} compact status={alertStatusOf(r)} />
                <McStrip r={r} />
                <LifeThesis life={r.lifecycle} />
                <CardActions r={r} />
                <Tags r={r} hideLock />
              </li>
            ))}
          </ul>
          {rows.length > shown && (
            <button className="k-btn k-more" onClick={() => setPaging({ sig, n: shown + PAGE })}>Show more ({rows.length - shown} left)</button>
          )}
        </>
      )}
    </>
  );
}

function RangeField({ label, unit, v, set, bad }: { label: string; unit: string; v: RangeText; set: (v: RangeText) => void; bad: boolean }) {
  return (
    <div className={`k-range ${bad ? "bad" : ""}`}>
      <span>{label} <em>{unit}</em></span>
      <div>
        <input inputMode="decimal" value={v.min} onChange={(e) => set({ ...v, min: e.target.value })} placeholder="min" aria-label={`${label} min`} />
        <i>–</i>
        <input inputMode="decimal" value={v.max} onChange={(e) => set({ ...v, max: e.target.value })} placeholder="max" aria-label={`${label} max`} />
      </div>
    </div>
  );
}


/** CRY-59: extra discovery sources. The first source that brought the token in is bold; "+n" for the rest. */
function SourcePills({ r }: { r: TokenRow }) {
  const srcs = r.sources ?? [];
  if (!srcs.length) return null;
  const first = r.discoveredBy && srcs.includes(r.discoveredBy) ? r.discoveredBy : srcs[0];
  const title = `${r.discoveredBy ? `Brought in by ${SOURCE_TEXT[r.discoveredBy]}` : "Brought in by a tracked wallet"}. Listed by: ${srcs.map((s) => SOURCE_TEXT[s]).join(", ")}`;
  return <span className={`k-pill k-src${r.discoveredBy ? " k-src-first" : ""}`} title={title}>{SOURCE_SHORT[first]}{srcs.length > 1 ? ` +${srcs.length - 1}` : ""}</span>;
}

function TokenCell({ r, actions = true, pills = true }: { r: TokenRow; actions?: boolean; pills?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(r.mint).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); });
  };
  return (
    <div className="k-token">
      {r.imageUrl ? <img src={r.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="k-ph" />}
      <div className="k-token-txt">
        <div className="k-sym">
          <a href={`/tokens/${r.mint}`} className="k-sym-link"><b>{r.symbol ?? shortAddress(r.mint)}</b></a>
          {r.aPlus?.qualified ? <span className="k-pill aplus" title="A+ Catalyst">A+</span> : null}
          {r.sourceLabel ? <span className="k-pill" title="From wallet-follow survivors">{r.sourceLabel}</span> : null}
          <SourcePills r={r} />
          {actions && <a href={gmgnUrl(r.mint)} target="_blank" rel="noreferrer" className="k-gmgn" title="Open on GMGN"><img src="/gmgn.svg" alt="GMGN" /></a>}
          {actions && <button className="k-copy" onClick={copy} aria-label="Copy address">{copied ? <span className="k-dim">✓</span> : <Copy size={12} />}</button>}
        </div>
        <div className="k-name">{r.name ?? shortAddress(r.mint)}</div>
        {pills ? <LifePills life={r.lifecycle} compact status={alertStatusOf(r)} /> : null}
      </div>
    </div>
  );
}

function peakMult(entry: number | null, peak: number | null): string {
  if (entry == null || peak == null || !(entry > 0) || !(peak > 0)) return "";
  const x = peak / entry;
  return x >= 10 ? ` ${x.toFixed(1)}x` : ` ${x.toFixed(2)}x`;
}

function McStrip({ r }: { r: TokenRow }) {
  const entry = r.lock?.entryMcapUsd ?? r.entryMcapUsd;
  const peak = (Math.max(r.lifecycle?.peakMc ?? 0, r.peakMcapUsd ?? 0) || null) ?? (entry != null && r.lock?.peakGainPct != null ? entry * (1 + r.lock.peakGainPct / 100) : null);
  const now = r.mcapUsd;
  const nowPct = r.lock?.gainPct ?? r.gainPct;
  return (
    <div className="k-mcstrip">
      <div><span>Entry</span><b>{compactUsd(entry)}</b></div>
      <i>→</i>
      <div><span>Peak</span><b>{compactUsd(peak)}{peakMult(entry, peak)}</b></div>
      <i>→</i>
      <div><span>Now</span><b className={tone(nowPct)}>{compactUsd(now)}{nowPct != null ? ` ${signedPct(nowPct)}` : ""}</b></div>
    </div>
  );
}

function CardActions({ r }: { r: TokenRow }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(r.mint).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); });
  };
  return (
    <div className="k-card-actions">
      <button type="button" className="k-btn k-icon" onClick={copy} aria-label="Copy mint">{copied ? "Copied" : <><Copy size={14} /> Copy</>}</button>
      <a className="k-btn" href={gmgnUrl(r.mint)} target="_blank" rel="noreferrer"><img src="/gmgn.svg" alt="" className="k-gmgn-ico" /> GMGN</a>
      <a className="k-btn" href={`/tokens/${r.mint}`}>Details</a>
    </div>
  );
}

function pctOrDash(count: number, pct: number, empty: boolean) {
  if (empty) return "—";
  return `${count} · ${pct.toFixed(0)}%`;
}

function LockOverviewPanel({ ov, lockMc, counts, aPlusOnly, aPlusCount, tracked, lockedView, onLocked, onBand, onAPlus }: {
  ov: import("@/lib/tokens/view").LockOverview;
  lockMc: LockMcBandKey;
  counts: Record<LockMcBandKey, number>;
  aPlusOnly: boolean;
  aPlusCount: number;
  tracked: number;
  lockedView: boolean;
  onLocked: () => void;
  onBand: (k: LockMcBandKey) => void;
  onAPlus: (on: boolean) => void;
}) {
  const empty = ov.total === 0;
  const title = aPlusOnly
    ? `${ov.total} A+ at lock`
    : lockMc === "all"
      ? `${ov.total} first lock${ov.total === 1 ? "" : "s"}`
      : `${ov.total} / ${counts.all} first locks`;
  return (
    <section className={`k-overview${lockedView ? " on" : ""}`}>
      <button type="button" className="k-overview-head" onClick={onLocked} aria-pressed={lockedView}>
        <div>
          <span className="k-overview-kicker">Conf80 Locked</span>
          <h2>{title}</h2>
        </div>
        <p className="k-overview-stages">
          Active {ov.active} · Survived dip {ov.survivedDip} · Cooling {ov.cooling} · Dead {ov.dead}
        </p>
      </button>
      <div className="k-ov-bands" role="group" aria-label="Entry market cap band">
        {LOCK_MC_BANDS.map((b) => {
          const n = counts[b.key];
          const label = b.key === "all" ? `${b.label} · ${n}` : `${b.label} · ${n}`;
          return (
            <button
              key={b.key}
              type="button"
              className={`k-ov-band${!aPlusOnly && lockMc === b.key ? " on" : ""}`}
              aria-pressed={!aPlusOnly && lockMc === b.key}
              onClick={() => onBand(b.key)}
            >
              {label}
            </button>
          );
        })}
        <button
          type="button"
          className={`k-ov-band aplus${aPlusOnly ? " on" : ""}`}
          aria-pressed={aPlusOnly}
          onClick={() => onAPlus(!aPlusOnly)}
        >
          A+ at lock · {aPlusCount}
        </button>
      </div>
      <dl className="k-ov-grid">
        <div><dt>2× win rate (resolved locks)</dt><dd>{ov.resolved ? `${ov.inProfit}/${ov.resolved} · ${ov.inProfitPct.toFixed(1)}%` : "—"}</dd></div>
        <div><dt>Hit 2x</dt><dd>{pctOrDash(ov.hit2x, ov.hit2xPct, empty)}</dd></div>
        <div><dt>Median peak</dt><dd>{empty ? "—" : signedPct(ov.medianPeakPct)}</dd></div>
        <div><dt>Median time to peak</dt><dd>{empty ? "—" : fmtMinutes(ov.medianTimeToPeakMinutes)}</dd></div>
      </dl>
      <div className="k-ov-arch">
        {ov.archetypes.filter((a) => a.key !== "unknown" || a.locks > 0).map((a) => (
          <span key={a.key} className={`k-lpil arch-${a.key}`}>{a.label} {a.locks} · 2x {a.hit2x}</span>
        ))}
        <span className="k-dim">Tracked {tracked}{ov.relocks ? ` · ${ov.relocks} re-lock${ov.relocks === 1 ? "" : "s"} excluded from stats` : ""}</span>
      </div>
    </section>
  );
}

function Conf({ r, big }: { r: TokenRow; big?: boolean }) {
  return (
    <div className={`k-conf ${big ? "big" : ""}`}>
      <b className={confTone(r.confidence)}>{r.confidence ?? "—"}</b>
      {r.confDelta != null && <span className={tone(r.confDelta)}>{fmtDelta(r.confDelta)}</span>}
    </div>
  );
}

function Scores({ r }: { r: TokenRow }) {
  return (
    <span className="k-scores">
      {[r.safety, r.momentum, r.flow].map((v, i) => <span key={i} className={`k-score ${scoreTone(v)}`}>{v ?? "—"}</span>)}
    </span>
  );
}

function LockCell({ r }: { r: TokenRow }) {
  const l = r.lock!;
  return (
    <div>
      <TokenReturn value={l.gainPct} baseline="Conf80 lock" className={tone(l.gainPct)} /> / <TokenReturn value={l.peakGainPct} baseline="Conf80 lock" peak className={tone(l.peakGainPct)} />
      <div className="k-dim">{compactUsd(l.entryMcapUsd)} · conf {l.entryConfidence}→{r.confidence ?? "—"}</div>
      <div className="k-dim">{fmtTime(l.lockedAt)}</div>
    </div>
  );
}

function LockLine({ r }: { r: TokenRow }) {
  const l = r.lock!;
  return (
    <div className="k-lockline">
      <b>Conf80 lock</b> {fmtTime(l.lockedAt)} · MC {compactUsd(l.entryMcapUsd)} · conf {l.entryConfidence}→{r.confidence ?? "—"}
      {l.minConfidence != null ? ` (min ${l.minConfidence})` : ""} · now <span className={tone(l.gainPct)}>{signedPct(l.gainPct)}</span> · peak <span className={tone(l.peakGainPct)}>{signedPct(l.peakGainPct)}</span>
    </div>
  );
}

function Tags({ r, hideLock }: { r: TokenRow; hideLock?: boolean }) {
  const openWallets = useContext(WalletFocusCtx);
  const tags = tagsFor(r.gmgn, r.late, r.conviction);
  if (r.lock && !hideLock) tags.unshift({ label: "Conf80", tone: "good" });
  if (!r.lock && r.ready?.passing) tags.unshift({ label: "Ready, waiting for $11K", tone: "warn" });
  if (r.aPlus?.qualified) tags.unshift({ label: "A+ Catalyst", tone: "good" });
  if (r.multi) tags.unshift({ label: `Multi Intel ×${r.multi.wallets}`, tone: "good" });
  if (!tags.length) return null;
  return (
    <div className="k-tags">
      {tags.map((t) => {
        const kind = t.kind;
        return kind === "sm" || kind === "kol" ? (
          <button key={t.label} type="button" className={`k-tag ${t.tone} k-tag-btn`} onClick={() => openWallets({ mint: r.mint, kind })} title={`Show ${kind === "sm" ? "smart money" : "KOL"} wallets`}>
            {t.label}
          </button>
        ) : (
          <span key={t.label} className={`k-tag ${t.tone}${t.label === "A+ Catalyst" ? " aplus" : ""}${t.label.startsWith("Multi Intel") ? " multi" : ""}`} title={t.label.startsWith("Multi Intel") ? `Bought by ${r.multi?.labels.join(", ")}` : undefined}>{t.label}</span>
        );
      })}
    </div>
  );
}

function WalletHost({ children }: { children: ReactNode }) {
  const [focus, setFocus] = useState<WalletFocus | null>(null);
  return (
    <WalletFocusCtx.Provider value={setFocus}>
      {children}
      {focus && <WalletSheet mint={focus.mint} kind={focus.kind} onClose={() => setFocus(null)} />}
    </WalletFocusCtx.Provider>
  );
}

function WalletSheet({ mint, kind, onClose }: { mint: string; kind: "sm" | "kol"; onClose: () => void }) {
  const [data, setData] = useState<WalletLists | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    void fetch(`/api/token-wallets?mint=${encodeURIComponent(mint)}`, { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Failed (${res.status})`);
        if (live) setData(body as WalletLists);
      })
      .catch((err: unknown) => { if (live) setError(err instanceof Error ? err.message : "Could not load wallets"); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [mint]);
  const smart = data?.smart ?? [];
  const kol = data?.kol ?? [];
  return (
    <div className="k-sheet-bg" onClick={onClose} role="presentation">
      <div className="k-sheet" role="dialog" aria-label="Smart money and KOL wallets" onClick={(e) => e.stopPropagation()}>
        <div className="k-sheet-head">
          <div>
            <b>{kind === "sm" ? "Smart money" : "KOL"} wallets</b>
            <div className="k-dim">Tap an address to open GMGN, or copy it</div>
          </div>
          <button className="k-copy" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        {loading && <div className="k-dim">Loading wallets…</div>}
        {error && <div className="k-note" role="alert">{error}</div>}
        {data?.note && !error && <div className="k-dim">{data.note}</div>}
        {!loading && data && (
          <>
            <WalletGroup title={`Smart money · ${smart.length}`} wallets={smart} accent={kind === "sm"} />
            <WalletGroup title={`KOL · ${kol.length}`} wallets={kol} accent={kind === "kol"} />
            {smart.length === 0 && kol.length === 0 && !data.note && <div className="k-dim">No smart money or KOL wallets on this token right now.</div>}
          </>
        )}
      </div>
    </div>
  );
}

function WalletGroup({ title, wallets, accent }: { title: string; wallets: WalletLists["smart"]; accent: boolean }) {
  if (!wallets.length) return <div className={`k-wgroup ${accent ? "accent" : ""}`}><div className="k-gate-title">{title}</div><div className="k-dim">None listed</div></div>;
  return (
    <div className={`k-wgroup ${accent ? "accent" : ""}`}>
      <div className="k-gate-title">{title}</div>
      <ul className="k-wallets">
        {wallets.map((w) => <WalletRow key={w.address} address={w.address} name={w.name} winRate={w.winRate} />)}
      </ul>
    </div>
  );
}

function WalletRow({ address, name, winRate }: { address: string; name: string | null; winRate: number | null }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(address).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); });
  };
  return (
    <li className="k-wallet">
      <div className="k-wallet-id">
        <a href={`https://gmgn.ai/sol/address/${address}`} target="_blank" rel="noreferrer">
          {name ? <><b>{name}</b> <span className="k-mono">{shortAddress(address)}</span></> : <span className="k-mono">{shortAddress(address)}</span>}
          <ExternalLink size={11} />
        </a>
        {winRate != null && Number.isFinite(winRate) && <span className="k-dim">Win {Math.round(winRate <= 1 ? winRate * 100 : winRate)}%</span>}
      </div>
      <button className="k-btn k-icon" onClick={copy} aria-label="Copy wallet">{copied ? "✓" : <Copy size={14} />}</button>
    </li>
  );
}

