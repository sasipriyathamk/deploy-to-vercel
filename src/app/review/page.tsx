import { DeepnetsCaptureButton } from "@/components/ui/deepnets-capture-button";
import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { confOf, CONF_STEPS, loadReview, reviewStats, type ConfStep, type Outcome } from "@/lib/ui/data";
import { istDateTime, istTime, usd, xs } from "@/lib/ui/format";
import { loadPurgeCounts } from "@/lib/purge/sub5k";
import { SortTable, type SortCol, type SortRow } from "@/components/ui/sort-table";
import { Shell } from "@/components/ui/shell";
import { Avatar } from "@/components/ui/avatar";
import { Chip, ConfBadge, ExtLinks, GainPill, Stat, Tag, XBadge } from "@/components/ui/bits";
import { loadDeepnetsReviews } from "@/lib/ui/deepnets-data";
import { loadCaptureCandidates } from "@/lib/ui/deepnets-jobs";
import DeepnetsQueue from "./DeepnetsQueue";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Review" };

type Filter = "all" | Outcome;
const FILTERS: Filter[] = ["all", "win", "open", "loss"];
const F_LABEL: Record<Filter, string> = { all: "All", win: "Hit 2x", open: "Open", loss: "Lost" };

const OUTCOME_RANK: Record<Outcome, number> = { win: 2, open: 1, loss: 0 };
const REVIEW_COLS: SortCol[] = [
  { label: "Token", sort: "text" }, { label: "Locked (IST)", sort: "num" }, { label: "Conf", cls: "c", sort: "num" }, { label: "Lock MC", cls: "r", sort: "num" }, { label: "Peak", cls: "r", sort: "num" },
  { label: "Hit 2x", sort: "num" }, { label: "Now MC", cls: "r", sort: "num" }, { label: "Now", cls: "r", sort: "num" }, { label: "Result", sort: "num" }, { label: "Links", cls: "r" },
];

function href(f: Filter, conf: ConfStep) {
  const p = new URLSearchParams();
  if (f !== "all") p.set("o", f);
  if (conf) p.set("conf", String(conf));
  const q = p.toString();
  return q ? `/review?${q}` : "/review";
}

export default async function ReviewPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const f: Filter = FILTERS.includes(sp.o as Filter) ? (sp.o as Filter) : "all";
  const conf = confOf(sp.conf);
  const db = await getDb();
  const [all, purged] = await Promise.all([loadReview(db), loadPurgeCounts(db).catch(() => null)]);
  const byConf = conf ? all.filter((r) => (r.lock?.conf ?? 0) >= conf) : all;
  const s = reviewStats(byConf);
  const rows = f === "all" ? byConf : byConf.filter((r) => r.outcome === f);
  const reviews = await loadDeepnetsReviews(db, rows.map((r) => r.mint));
  const captureCandidates = await loadCaptureCandidates(db);
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  return (
    <Shell current="review" updatedAt={`${istTime(now)} IST`}>
      <div className="page-h">
        <h1>Lock review</h1>
        <p className="dim">Every Conf80 lock and how it did since the lock MC. Hit 2x is sticky (a later dump does not undo it). Lost = never hit 2x and now at or below 0.15x, or under $5K. Stats leave out entries above $600K (log only).</p>
      </div>
      <section className="stats">
        <Stat label="Locks" value={s.locks} sub={conf ? `lock conf ${conf}+` : "all confidence"} />
        <Stat label="Hit 2x" value={s.win} sub={s.locks ? `${Math.round((s.win / s.locks) * 100)}% of locks` : undefined} />
        <Stat label="Win rate" value={s.winRate != null ? `${Math.round(s.winRate * 100)}%` : "—"} sub={`${s.win} won · ${s.loss} lost · ${s.open} open`} />
        <Stat label="Lost" value={s.loss} />
        <Stat label="Median peak" value={xs(s.medPeakX)} toneX={s.medPeakX} />
        <Stat label="Median now" value={xs(s.medNowX)} toneX={s.medNowX} />
        <Stat label="At or above lock" value={s.alive} sub="now ≥ 1x" />
      </section>
      {purged && purged.rugged + purged.ranThenRugged > 0 ? <p className="dim purged-note">Purged under $5K: {purged.rugged} rugged, {purged.ranThenRugged} ran then rugged.</p> : null}
      <details className="card pad"><summary>Deepnets capture queue · {captureCandidates.length} eligible</summary><DeepnetsQueue candidates={captureCandidates} /></details>
      <div className="toolbar">
        <div className="tabs">{FILTERS.map((x) => <Chip key={x} href={href(x, conf)} on={x === f}>{F_LABEL[x]} <span className="cnt">{x === "all" ? byConf.length : byConf.filter((r) => r.outcome === x).length}</span></Chip>)}</div>
        <div className="seg">{CONF_STEPS.map((c) => <Chip key={c} href={href(f, c)} on={c === conf}>{c === 0 ? "Any conf" : `${c}+`}</Chip>)}</div>
      </div>
      <div className="tbl-wrap card">
        <SortTable wrap={null} cols={REVIEW_COLS} rows={rows.map((r): SortRow => ({
          key: r.mint,
          cls: r.logOnly ? "muted" : undefined,
          cc: [undefined, "dim", undefined, "num", undefined, "dim", "num", undefined, undefined, undefined],
          cells: [
            <Link key="t" href={`/tokens/${r.mint}`} className="tok"><Avatar src={r.image} label={r.symbol} size={28} /><span><b>{r.symbol}</b>{r.intel ? <Tag kind="intel">Intel</Tag> : null}{r.logOnly ? <Tag kind="muted">log only</Tag> : null}</span></Link>,
            istDateTime(r.lock?.at), <a key="c" href={`/tokens/${r.mint}#observations`} aria-label={`Lock confidence and observations for ${r.symbol}`}><ConfBadge conf={r.lock?.conf ?? null} title="Confidence at lock" /></a>, usd(r.lock?.entry), <XBadge key="p" x={r.peakX} />,
            r.hit2xAt ? istTime(r.hit2xAt) : r.outcome === "win" ? "yes" : "—", usd(r.mcap), <GainPill key="n" x={r.nowX} />,
            <Tag key="o" kind={r.outcome}>{r.outcome === "win" ? "2x win" : r.outcome === "loss" ? "lost" : "open"}</Tag>, <span key="l"><ExtLinks mint={r.mint} review={reviews[r.mint]} />{r.lock && !reviews[r.mint] && r.status === "watching" && (r.mcap ?? 0) >= 5000 && <DeepnetsCaptureButton mint={r.mint} symbol={r.symbol} confidence={r.confidence} mc={r.mcap} />}</span>,
          ],
          sv: [r.symbol, r.lock?.at ?? null, r.lock?.conf ?? null, r.lock?.entry ?? null, r.peakX, r.hit2xAt ?? (r.outcome === "win" ? 0 : null), r.mcap, r.nowX, OUTCOME_RANK[r.outcome], null],
        }))} />
        {rows.length === 0 ? <div className="empty">No locks match.</div> : null}
      </div>
    </Shell>
  );
}
