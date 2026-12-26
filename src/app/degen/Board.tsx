"use client";
import { CodexLink } from "@/components/ui/codex-link";
import { DeepnetsCaptureButton } from "@/components/ui/deepnets-capture-button";
import { useState, useEffect } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { Zap, ArrowLeft, RefreshCw, Download } from "lucide-react";
import type { Data } from "@/lib/degen/read";
import { activity, support } from "@/lib/degen/activity";
import { band, bands, windows } from "@/lib/degen/model";
import { money, fmt, pct, change, clock, type N } from "@/lib/desk/model";
import type { Detail } from "@/lib/desk/detail";
import { useLiveDexPrices } from "../desk/useLiveDexPrices";
import base from "../desk/desk.module.css";
import s from "./board.module.css";
const Inspect = dynamic(() => import("../desk/Inspect"), { ssr: false });
type Item = Data["rows"][number];
const priority = (r: Item) => (r.score ?? 0) >= 90;
const hit = (r: Item) => r.minutes != null && r.minutes <= 120;
function summary(rows: Item[]) {
  const mature = rows.filter((r) => r.elapsed >= 120);
  const hits = mature.filter(hit).length;
  return {
    mature: mature.length,
    hits,
    rate: mature.length ? fmt((100 * hits) / mature.length) + "%" : "Pending",
    targets: rows.filter((r) => r.outcome === "Target 2×").length,
    stops: rows.filter((r) => r.outcome === "Stop −30%").length,
  };
}
function exportDay(data: Data, rows: Item[]) {
  const lines = [
    [
      "Date IST",
      "Mint",
      "Symbol",
      "Lock UTC",
      "MC",
      "Liquidity",
      "Confidence",
      "Demand",
      "Delay minutes",
      "Stored MC",
      "Stored source",
      "Stored state",
      "V0 at lock",
      "Band",
      "2x minutes",
      "Mature 2h",
      "First sample minutes",
      "First sample MC",
      "Phase",
      "Paper",
      "Quality %",
      "Sample confirmation",
      "Sample risk",
      "Reasons",
      "Paper entry UTC",
      "Target MC",
      "Stop MC",
      "Last paper sample UTC",
      "Last MC",
      "Observed change %",
      "Worst drawdown %",
      "Sources",
      "Gaps",
      "Review",
      "Manual",
      "Deepnets",
      "Catalysts",
      "2x before first quote",
      "Fixed exit %",
      "Split exit %",
      "Split status",
      "Half sold UTC",
      "Half sold MC",
      "Split last UTC",
      "Split last MC",
      "Confirmation evidence",
      ...windows.map((m) => m + "m %"),
    ],
    ...rows.map((r) => [
      data.date,
      r.mint,
      r.symbol,
      new Date(r.at).toISOString(),
      r.lock,
      r.liq,
      r.confidence,
      r.demand,
      r.delay,
      r.mc,
      r.feed,
      activity(r, data.now),
      r.score,
      band(r.score),
      r.minutes,
      r.elapsed >= 120,
      r.firstMinute,
      r.firstQuote,
      r.pattern,
      r.outcome,
      r.quality,
      r.confirmation,
      r.risk,
      r.reasons.join(" / "),
      r.trade ? new Date(r.trade.at).toISOString() : "",
      r.trade?.target,
      r.trade?.stop,
      r.trade ? new Date(r.trade.lastAt).toISOString() : "",
      r.trade?.last,
      r.trade?.observedReturn,
      r.trade?.worst,
      r.sources.join(" / "),
      r.gaps.join(" / "),
      r.review,
      r.manual,
      r.dn,
      r.catalysts.join(" / "),
      r.missedDouble,
      r.baselineGain,
      r.split?.gain,
      r.split?.status,
      r.split?.partialAt ? new Date(r.split.partialAt).toISOString() : "",
      r.split?.partialMc,
      r.split ? new Date(r.split.at).toISOString() : "",
      r.split?.last,
      r.inputs.join(" / "),
      ...r.returns,
    ]),
  ];
  const csv = lines
    .map((line) =>
      line
        .map((v) => {
          const str = String(v ?? "");
          return (
            '"' +
            (typeof v === "string" && /^\s*[=+@-]/.test(str) ? "'" : "") +
            str.replaceAll('"', '""') +
            '"'
          );
        })
        .join(","),
    )
    .join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  a.download = "Keel-V0-" + data.date + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function Delta({ value }: { value: N }) {
  return (
    <b className={value == null ? "" : value < 0 ? s.red : s.green}>
      {value == null ? "—" : pct(value)}
    </b>
  );
}
export default function Board({
  data,
  today,
  initialMint,
}: {
  data: Data;
  today: string;
  initialMint: string;
}) {
  const router = useRouter();
  const [filter, setFilter] = useState("All"),
    [phase, setPhase] = useState(""),
    [sort, setSort] = useState("Score"),
    [query, search] = useState(initialMint),
    [page, go] = useState(0);
  const [detail, open] = useState<Detail | null>(null),
    [busy, load] = useState(""),
    [failure, fail] = useState("");
  const [updates, save] = useState<Record<string, Partial<Item>>>({});
  const rows = data.rows.map((r) => ({ ...r, ...updates[r.mint] }));
  const paired = rows.flatMap((r) =>
    r.baselineGain != null && r.split?.gain != null
      ? [{ fixed: r.baselineGain, split: r.split.gain }]
      : [],
  );
  const mean = (key: "fixed" | "split") =>
    paired.length
      ? pct(paired.reduce((sum, p) => sum + p[key], 0) / paired.length)
      : "—";
  const coverage = (minutes: number) => {
    const due = rows.filter((r) => r.elapsed >= minutes);
    return (
      due.filter((r) => r.firstMinute != null && r.firstMinute <= minutes)
        .length +
      " / " +
      due.length
    );
  };
  const isToday = data.date === today;
  const [scope, selectScope] = useState(
    isToday && !initialMint ? "Active" : "Full day",
  );
  const inScope = (state: string) =>
    scope === "Full day" ||
    (scope === "Active" ? state === "Active" : state !== "Active");
  useEffect(() => {
    if (!isToday || detail || busy) return;
    const timer = setInterval(() => {
      if (!document.hidden) router.refresh();
    }, 65000);
    return () => clearInterval(timer);
  }, [isToday, detail, busy, router]);
  const matches = rows.filter(
    (r) =>
      (filter === "All" ||
        filter === band(r.score) ||
        (filter === "Missed 2×" && r.missedDouble) ||
        (filter === "High risk" &&
          (r.risk === "High" ||
            !["Active", "Needs price"].includes(activity(r, data.now)))) ||
        (filter === "Paper open" && r.outcome === "Open") ||
        (filter === "Gaps" && r.gaps.length) ||
        (filter === "Unreviewed" && r.review === "Unreviewed") ||
        (filter === "2× in 2h" && hit(r)) ||
        (filter === "First 2h" && r.elapsed < 120)) &&
      (r.symbol + " " + r.mint + " " + r.pattern)
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const matching = matches
    .filter((r) => !phase || r.pattern === phase)
    .sort((a, b) =>
      sort === "Phase A–Z" || sort === "Phase Z–A"
        ? (sort === "Phase A–Z" ? 1 : -1) *
            a.pattern.localeCompare(b.pattern, "en") || b.at - a.at
        : sort === "Quality"
          ? b.quality - a.quality
          : sort === "Confirmation"
            ? (b.confirmation ?? -1) - (a.confirmation ?? -1)
            : sort === "Newest"
              ? b.at - a.at
              : sort === "Liquidity"
                ? (b.liq ?? 0) - (a.liq ?? 0)
                : sort === "Confidence"
                  ? (b.confidence ?? 0) - (a.confidence ?? 0)
                  : (b.score ?? -1) - (a.score ?? -1) || b.at - a.at,
    );
  // Base polling on stored rows so a falling quote cannot unmount its own
  // subscription, return to the list, then start a new request loop.
  const candidates = matching.filter((r) => inScope(activity(r, data.now)));
  const offset =
    Math.min(page, Math.max(0, Math.ceil(candidates.length / 24) - 1)) * 24;
  const { ticks, status, recent } = useLiveDexPrices(
    isToday ? candidates.slice(offset, offset + 30).map((r) => r.mint) : [],
    true,
  );
  function quote(r: Item) {
    const t = isToday
      ? ticks[r.mint]?.pair.marketCap != null
        ? ticks[r.mint]
        : recent[r.mint]
      : undefined;
    if (
      !t ||
      t.at < (r.priceAt ?? 0) ||
      data.now - t.at > 65000 ||
      t.pair.marketCap == null ||
      !Number.isFinite(t.pair.marketCap)
    )
      return r;
    return {
      ...r,
      mc: t.pair.marketCap,
      depthNow: t.pair.liquidity?.usd ?? r.depthNow,
      priceAt: t.at,
      feed: t === ticks[r.mint] ? "Live" : "Recent DEX",
    };
  }
  function state(r: Item) {
    const q = quote(r);
    return activity(
      q,
      Math.max(
        data.now,
        q.feed === "Live" || q.feed === "Recent DEX" ? (q.priceAt ?? 0) : 0,
      ),
    );
  }
  const active = rows.filter((r) => state(r) === "Active");
  // Counts respect the other filters. Keep the selected phase after a refresh
  // even when its last token moves into a different phase.
  const phases = new Map<string, number>();
  if (phase) phases.set(phase, 0);
  for (const r of matches) {
    if (inScope(state(r)))
      phases.set(r.pattern, (phases.get(r.pattern) ?? 0) + 1);
  }
  const filtered = matching.filter((r) => inScope(state(r)));
  const last = Math.max(0, Math.ceil(filtered.length / 24) - 1),
    current = Math.min(page, last);
  const visible = filtered.slice(current * 24, current * 24 + 24);
  const all = summary(rows),
    top = rows.filter(priority),
    best = summary(top);
  async function inspect(mint: string) {
    load(mint);
    fail("");
    try {
      const res = await fetch("/api/desk/token/" + mint, { cache: "no-store" });
      if (!res.ok) throw Error();
      open(await res.json());
    } catch {
      fail(mint);
    } finally {
      load("");
    }
  }
  function update(patch: Partial<Item>) {
    if (!detail) return;
    const { mint } = detail.t;
    save((old) => ({ ...old, [mint]: { ...old[mint], ...patch } }));
  }
  return (
    <div className={base.desk}>
      <div className={s.board}>
        <header className={s.bar}>
          <a href="/desk">
            <ArrowLeft size={15} /> Trader Desk
          </a>
          <span>KEEL &nbsp; / &nbsp; SOLANA</span>
          <strong className={status === "Live" ? s.green : s.gold}>
            ● {isToday ? status : "Daily replay"}
          </strong>
        </header>
        <div className={s.bar}>
          <div>
            <h1>
              <Zap size={26} fill="currentColor" /> Degen Mode
            </h1>
            <p>First locks · $11K to under $80K · Paper study V0</p>
          </div>
          <div className={s.tools}>
            <input
              aria-label="Review date IST"
              type="date"
              value={data.date}
              max={today}
              onChange={(e) => {
                if (e.target.value && e.target.validity.valid)
                  router.push("/degen?day=" + e.target.value);
              }}
            />
            <button
              aria-label="Refresh observations"
              onClick={() => router.refresh()}
            >
              <RefreshCw size={16} />
            </button>
            <button onClick={() => exportDay(data, rows)}>
              <Download size={16} />
              CSV
            </button>
          </div>
        </div>
        <div className={s.stats}>
          {[
            ["Day cohort", rows.length, data.total + " first locks"],
            [
              "At lock · 90+",
              top.length,
              top.filter((r) => r.elapsed < 120).length + " under 2h",
            ],
            [
              "2× within 2h",
              all.rate,
              all.hits + " of " + all.mature + " mature",
            ],
            [
              "90+ • 2× in 2h",
              best.rate,
              best.hits + " of " + best.mature + " mature",
            ],
            [
              "Paper • target / stop",
              all.targets + " / " + all.stops,
              "First observed barrier",
            ],
            [
              "Data gaps",
              rows.filter((r) => r.gaps.length).length,
              rows.filter((r) => r.score == null).length + " unscored",
            ],
          ].map(([title, n, sub]) => (
            <div key={title}>
              <small>{title}</small>
              <strong>{n}</strong>
              <small>{sub}</small>
            </div>
          ))}
        </div>
        <details className={s.panel}>
          <summary>Score guide & daily results ↓</summary>
          <h2>
            {data.date > "2026-12-13" ? "Forward review" : "Exploratory review"}{" "}
            · {data.date}
          </h2>
          <p>Checkpoint coverage · observed / due</p>
          <div className={s.times}>
            {windows.map((w, i) => {
              const due = rows.filter((r) => r.elapsed >= w);
              return (
                <div key={w}>
                  {w}m
                  <b>
                    {due.filter((r) => r.returns[i] != null).length} /{" "}
                    {due.length}
                  </b>
                </div>
              );
            })}
          </div>
          <p>
            {rows.filter((r) => r.trade).length} paper entries ·{" "}
            {rows.filter((r) => r.outcome === "Sparse").length} interrupted ·{" "}
            {rows.filter((r) => r.outcome === "Neither").length} neither barrier
            · {rows.filter((r) => r.outcome === "Open").length} open
          </p>
          <p>
            First quote by 1m · {coverage(1)} — by 5m · {coverage(5)} — 2×
            before first quote · {rows.filter((r) => r.missedDouble).length}
          </p>
          <section className={s.audit}>
            <b>Paper comparison · {paired.length} completed pairs</b>
            <p>
              Mean change · fixed {mean("fixed")} · split {mean("split")} ·
              split ahead in {paired.filter((p) => p.split > p.fixed).length}
            </p>
            <p>
              Same entry and −30% stop. Fixed exits at 2×. Split sells half at
              1.5× and trails the rest 25% below peak. Both end at 120m. Sampled
              MC only, before costs. Gaps over 30m or no quote in the final 5m
              exclude unresolved paths.
            </p>
          </section>
          <p>
            Quality counts available rank inputs, follow-up, continuity, latest
            depth, early entry evidence and due checkpoints. Catalyst
            availability is separate.
          </p>
          <p>
            Experimental confirmation adds 25 each for liquidity at or above
            lock, MC up ≥5% over a 5–15 minute comparison, five-minute volume
            pace ≥1.5× the hourly average and buy share ≥55%. All four readings
            are required. Scores above 50 also require $1K and 20 trades in the
            last 5m at ≥1× pace. Flow expires after 5m. Exit risk uses recorded
            market changes only. Market context expires after 15 minutes without
            a sample.
          </p>
          <p>
            Early expansion doubles within 30m. Sustained growth needs ≥15% MC
            and ≥10% liquidity growth over 25–60m. Liquidity recovery needs a
            ≥25% rebound after falling below 80% of lock and restored depth.
            Reactivation needs pace rising from below 1× to ≥2× with rising MC,
            ≥55% buys and the activity minimum.
          </p>
          <p>
            Priority is a research rank. A 90 is not a 90% probability. V0 was
            designed on 13 Dec 2026 data. Treat that day as exploratory. Collect
            500 later locks including at least 100 priority cases before
            reassessing.
          </p>
          <p>
            First seen to lock ≤15 / 30 / 60 / over 60 min earns 40 / 25 / 10 /
            0. Liquidity ≥$15K / $10K / $8K / lower earns 25 / 20 / 15 / 0. Cap
            $11–&lt;20K / $20–&lt;50K / $50–&lt;80K earns 10 / 20 / 15.
            Confidence 80–82 / 83–84 / 85+ earns 5 / 10 / 15.
          </p>
          <p>
            Excluded from {data.total} records · {data.excluded.ledger} ledger
            only · {data.excluded.baseline} no baseline · {data.excluded.cap}{" "}
            outside cap · {data.excluded.demand} no tracked pre-lock buy.
          </p>
          <p>
            2× counts stored hit times within 120 minutes across all mature
            rows, including sparse histories. Unseen moves can understate the
            rate. Paper replay uses the first sample within 5 minutes at 90–120%
            of lock cap with ≥85% of lock liquidity. First observed double or
            −30% from that quote over 120 minutes wins the race. Gaps over 30
            minutes censor the path. No fills, costs or P&amp;L assumed.
          </p>
          <div className={s.matrix}>
            <b>Band</b>
            <b>Locks</b>
            <b>2× / mature</b>
            <b>Target / stop</b>
          </div>
          {bands.map((b) => {
            const group = rows.filter((r) => band(r.score) === b),
              v = summary(group);
            return (
              <div className={s.matrix} key={b}>
                <span>{b}</span>
                <span>{group.length}</span>
                <span>
                  {v.hits} / {v.mature}
                </span>
                <span>
                  {v.targets} / {v.stops}
                </span>
              </div>
            );
          })}
        </details>
        <nav className={s.scope} aria-label="Market status">
          {["Active", "Inactive", "Full day"].map((name, i) => (
            <button
              key={name}
              aria-pressed={scope === name}
              onClick={() => {
                selectScope(name);
                go(0);
              }}
            >
              {name} ·{" "}
              {[active.length, rows.length - active.length, rows.length][i]}
            </button>
          ))}
        </nav>
        <small>
          Active requires a price within 30 min, MC ≥$5K, no dead flag, and more
          than 15% of lock MC. Known liquidity below $500 is excluded. Day stats
          and CSV retain every eligible lock.
        </small>
        <div className={s.tools}>
          <input
            placeholder="Token, mint or pattern"
            aria-label="Search"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              go(0);
            }}
          />
          <select
            className={s.phase}
            aria-label="Market phase"
            value={phase}
            onChange={(e) => {
              setPhase(e.target.value);
              go(0);
            }}
          >
            <option value="">All phases</option>
            {Array.from(phases)
              .sort(([a], [b]) => a.localeCompare(b, "en"))
              .map(([name, count]) => (
                <option key={name} value={name}>
                  {name} · {count}
                </option>
              ))}
          </select>
          <select
            aria-label="Filter"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              go(0);
            }}
          >
            {[
              "All",
              "First 2h",
              ...bands,
              "Gaps",
              "High risk",
              "Paper open",
              "Unreviewed",
              "2× in 2h",
              "Missed 2×",
            ].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <select
            aria-label="Sort"
            value={sort}
            onChange={(e) => {
              setSort(e.target.value);
              go(0);
            }}
          >
            {[
              "Score",
              "Newest",
              "Phase A–Z",
              "Phase Z–A",
              "Liquidity",
              "Confidence",
              "Confirmation",
              "Quality",
            ].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </div>
        <div className={s.bar}>
          <small>
            {filtered.length} matches · {clock(data.now)} IST ·{" "}
            {isToday
              ? "Live caps where available"
              : "Historical locks · current reviews"}
          </small>
          <small>Patterns use stored samples and captures through +8h</small>
        </div>
        {!visible.length && <p>No eligible locks match this view.</p>}
        <div className={s.grid}>
          {visible.map((r) => {
            const q = quote(r),
              cap = q.mc,
              reason = state(r),
              inactive = reason !== "Active";
            const stopped = r.outcome === "Stop −30%";
            const risk = inactive
              ? reason === "Needs price"
                ? "Unknown"
                : "High"
              : r.risk;
            const fresh = !!q.priceAt && data.now - q.priceAt <= 1800000;
            return (
              <article
                key={r.mint}
                className={
                  inactive
                    ? s.inactive
                    : priority(r) && r.risk !== "High" && !stopped
                      ? s.priority
                      : ""
                }
              >
                <div className={s.bar}>
                  <div>
                    <h2>{r.symbol}</h2>
                    <small>
                      {r.mint.slice(0, 5)}…{r.mint.slice(-4)} · {clock(r.at)}
                    </small>
                  </div>
                  <strong className={s.score}>
                    {r.score ?? (r.priorDepth?.estimate != null ? "~" + r.priorDepth.estimate : "N/A")}
                    <small>{r.priorDepth?.estimate != null ? "Proxy only" : r.score == null ? "Incomplete" : "At lock"}</small>
                  </strong>
                </div>
                <div className={s.tags}>
                  {inactive && <span className={s.red}>{reason}</span>}
                  <span>
                    {inactive ? "Last phase · " : ""}
                    {r.pattern}
                  </span>
                  <span className={r.gaps.length ? s.gold : s.green}>
                    {r.gaps.length
                      ? r.gaps.length + (r.gaps.length === 1 ? " gap" : " gaps")
                      : "Core checks OK"}
                  </span>
                  <span>{r.review}</span>
                </div>
                <div className={s.numbers}>
                  <div>
                    Lock MC<b>{money(r.lock)}</b>
                  </div>
                  <div>
                    {fresh ? q.feed : "Old / unknown"} MC<b>{money(cap)}</b>
                  </div>
                  <div>
                    Since lock
                    <Delta value={change(cap, r.lock)} />
                  </div>
                  <div>
                    Lock depth<b>{money(r.liq)}</b>
                  </div>
                  <div>
                    Conf lock → now
                    <b>
                      {r.confidence ?? "—"} → {r.current ?? "—"}
                    </b>
                  </div>
                  <div>
                    First 2×
                    <b>
                      {r.minutes == null
                        ? r.elapsed < 120
                          ? "Pending"
                          : "Unseen"
                        : fmt(r.minutes) + "m"}
                    </b>
                  </div>
                </div>
                <div className={s.signals}>
                  <div>
                    Confirmation
                    <b>{inactive ? "—" : (r.confirmation ?? "—")}</b>
                  </div>
                  <div>
                    Exit risk
                    <b
                      className={
                        risk === "High"
                          ? s.red
                          : risk === "Low"
                            ? s.green
                            : s.gold
                      }
                    >
                      {risk === "Unknown" ? "Needs quote" : risk}
                    </b>
                  </div>
                  <div>
                    Quality<b>{r.quality}%</b>
                  </div>
                </div>
                {r.reasons.length > 0 && <small>{r.reasons.join(" · ")}</small>}
                <div className={s.times}>
                  {windows.map((w, i) => (
                    <div key={w}>
                      {w}m
                      {r.returns[i] == null ? <small>{r.checkpoints[i].status}</small> : <Delta value={r.returns[i]} />}
                    </div>
                  ))}
                </div>
                <div className={s.bar}>
                  <small>Paper replay</small>
                  <b
                    className={
                      r.outcome.startsWith("Stop")
                        ? s.red
                        : r.outcome.startsWith("Target")
                          ? s.green
                          : ""
                    }
                  >
                    {stopped ? "Stop breached" : r.outcome}
                  </b>
                </div>
                {r.missedDouble && (
                  <p className={s.gold}>2× recorded before first quote</p>
                )}
                {r.split && (
                  <p>
                    Split · {r.split.status}{" "}
                    {r.split.gain != null && <Delta value={r.split.gain} />}
                  </p>
                )}
                {stopped && r.trade && (
                  <p className={s.red}>
                    Stop −30% · first observed {pct(r.trade.observedReturn)} at{" "}
                    {clock(r.trade.lastAt)} IST
                  </p>
                )}
                <div className={s.support}>
                  {support(r).map((label) => (
                    <span key={label}>{label}</span>
                  ))}
                </div>
                {r.gaps.length > 0 && (
                  <p className={s.gold}>{r.gaps.join(" · ")}</p>
                )}
                <details>
                  <summary>Score & evidence ↓</summary>
                  <p>
                    V0 is frozen at lock. Quality measures data coverage.
                    Proxies are Keel Intel context only
                    {r.intelAt ? " from " + clock(r.intelAt) + " IST" : ""}.
                  </p>
                  <p>
                    {q.feed} ·{" "}
                    {q.priceAt ? clock(q.priceAt) + " IST" : "unknown time"} ·
                    liquidity {money(q.depthNow)}
                  </p>
                  {r.trade && (
                    <section className={s.audit}>
                      {r.split && (
                        <p>
                          Fixed {pct(r.baselineGain)} · split{" "}
                          {pct(r.split.gain)} ·{" "}
                          {r.split.partialAt
                            ? "half at " +
                              money(r.split.partialMc) +
                              " (" +
                              clock(r.split.partialAt) +
                              ")"
                            : "no partial exit"}{" "}
                          · stop {money(r.split.stop)} · last{" "}
                          {money(r.split.last)} at {clock(r.split.at)} IST
                        </p>
                      )}
                      <b>Paper path · {r.trade.source}</b>
                      <p>
                        {clock(r.trade.at)} · entry {money(r.trade.entry)} ·
                        target {money(r.trade.target)} · stop{" "}
                        {money(r.trade.stop)}
                      </p>
                      <p>
                        {clock(r.trade.lastAt)} · last observed{" "}
                        {money(r.trade.last)} ({pct(r.trade.observedReturn)}) ·
                        worst drawdown {pct(r.trade.worst)}
                      </p>
                      <p>
                        Range {money(r.trade.low)} – {money(r.trade.high)} ·
                        sampled only
                      </p>
                    </section>
                  )}
                  {r.signalAt && (
                    <p>
                      Confirmation inputs · {clock(r.signalAt)} IST ·{" "}
                      {r.inputs.join(" · ")}
                    </p>
                  )}
                  {r.priorDepth && (
                    <p>
                      Liquidity proxy {money(r.priorDepth.liq)} at{" "}
                      {clock(r.priorDepth.at)} IST · {r.priorDepth.source} · excluded from V0
                    </p>
                  )}
                  <p>
                    Sources · {r.sources.join(" / ") || "Awaiting evidence"}
                  </p>
                  {[
                    "Delay · " + fmt(r.delay) + " min",
                    "Liquidity",
                    "Market cap",
                    "Confidence",
                  ].map((label, i) => (
                    <div className={s.bar} key={label}>
                      {label}
                      <b>
                        {r.parts[i] ?? "?"} / {[40, 25, 20, 15][i]}
                      </b>
                    </div>
                  ))}
                  <p>
                    {r.demand} tracked buys by lock · {r.observations} samples ·
                    first quote {money(r.firstQuote)}{" "}
                    {r.firstMinute != null && "at +" + fmt(r.firstMinute) + "m"}
                  </p>
                  <p>
                    Last sample {r.seriesAt ? clock(r.seriesAt) : "unavailable"}{" "}
                    · depth vs lock {pct(r.depth)} · drawdown {pct(r.drawdown)}
                  </p>
                  <p>
                    Current context only · token score {r.token ?? "—"} · manual{" "}
                    {r.manual ?? "—"} · Deepnets {r.dn} ·{" "}
                    {r.catalysts.join(" · ") || "No catalyst records"}
                  </p>
                  {!r.priorDepth && r.nextDepth && <p>First follow-up depth {money(r.nextDepth.liq)} at {clock(r.nextDepth.at)} IST · after lock, excluded from V0</p>}
                  <p>Price readings from score history and DEX samples · {r.priceCount}</p>
                  {r.checkpoints.map(({ status, sample }, i) => (
                    <p key={windows[i]}>+{windows[i]}m · {status}
                      {sample && <> · {sample.source} at {clock(sample.at)} IST · MC {money(sample.mc)}</>}
                    </p>
                  ))}
                  <small>Stale readings are excluded after 5 minutes (2.5 minutes for +5). Proxy estimates never affect ranking or paper trades.</small>
                </details>
                <div className={s.actions}>
                  <a
                    href={"https://dexscreener.com/solana/" + r.mint}
                    target="_blank"
                    rel="noreferrer"
                  >
                    DEX ↗
                  </a>
                  <CodexLink mint={r.mint}/><a
                    href={"https://gmgn.ai/sol/token/" + r.mint}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open on GMGN"
                    aria-label={"Open " + r.symbol + " on GMGN"}
                    onClick={(event) => event.stopPropagation()}
                  >
                    GMGN ↗
                  </a>
                  <a
                    href={"https://deepnets.ai/token/" + r.mint}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open on Deepnets"
                    aria-label={"Open " + r.symbol + " on Deepnets"}
                    onClick={(event) => event.stopPropagation()}
                  >
                    Deepnets ↗
                  </a>
                  {!inactive && r.dn === "Unchecked" && (cap ?? 0) >= 5000 && <DeepnetsCaptureButton mint={r.mint} symbol={r.symbol} confidence={r.confidence} mc={cap} />}
                  <a href={"/tokens/" + r.mint + "#observations"}>Keel</a>
                  <button disabled={!!busy} onClick={() => inspect(r.mint)}>
                    {busy === r.mint
                      ? "Opening…"
                      : failure === r.mint
                        ? "Unavailable · retry"
                        : "Inspect & review"}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
        {last > 0 && (
          <div className={s.bar}>
            <button disabled={!current} onClick={() => go(current - 1)}>
              Previous
            </button>
            {current + 1} / {last + 1}
            <button disabled={current === last} onClick={() => go(current + 1)}>
              Next
            </button>
          </div>
        )}
        {detail && (
          <Inspect
            t={detail.t}
            initial={detail}
            now={data.now}
            tick={ticks[detail.t.mint]}
            edit={false}
            close={() => open(null)}
            onDN={(dn) => {
              update({ dn: dn.status });
              open({ ...detail, t: { ...detail.t, dn } });
            }}
            saved={(review) => {
              update({
                review: review.status,
                manual: review.manual,
                intelCount: review.intel,
                fomoScore: review.fomo,
              });
              open({ ...detail, t: { ...detail.t, review } });
            }}
          />
        )}
      </div>
    </div>
  );
}
