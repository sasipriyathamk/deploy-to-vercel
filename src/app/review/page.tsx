import { loadSharedLocks } from "@/lib/ui/lock-read-cache";
import { pageWindow } from "@/lib/ui/page-window";
import { ListPager } from "@/components/ui/list-pager";
import { DeepnetsCaptureButton } from "@/components/ui/deepnets-capture-button";
import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { confOf, CONF_STEPS, reviewStats, statsEligible, isVisibleLock, type ConfStep, type Outcome } from "@/lib/ui/data";
import { istDateTime, istTime, usd, xs } from "@/lib/ui/format";
import { loadPurgeCounts } from "@/lib/purge/sub5k";
import { SortTable, type SortCol, type SortRow } from "@/components/ui/sort-table";
import { Shell } from "@/components/ui/shell";
import { Avatar } from "@/components/ui/avatar";
import { Chip, ConfBadge, EntryBands, ExtLinks, GainPill, OutcomeTag, PeakMilestones, Stat, Tag, XBadge } from "@/components/ui/bits";
import { entryBandOf, matchesEntryBand, type EntryBand } from "@/lib/ui/entry-bands";
import { DN_FILTERS, DN_FILTER_LABEL, dnFilterOf, filterByDeepnets, type DnFilter } from "@/lib/ui/deepnets";
import { loadDeepnetsReviews } from "@/lib/ui/deepnets-data";
import { loadCaptureCandidates } from "@/lib/ui/deepnets-jobs";
import DeepnetsQueue from "./DeepnetsQueue";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Review" };

type Filter = "all" | "eligible" | "excluded" | Outcome;
const FILTERS: Filter[] = ["all", "eligible", "win", "open", "loss", "excluded"];
const F_LABEL: Record<Filter, string> = { all: "All logs", eligible: "Eligible", win: "Hit 2x", open: "Open", loss: "Lost", excluded: "Excluded" };

const OUTCOME_RANK: Record<Outcome, number> = { win: 2, open: 1, loss: 0 };
const REVIEW_COLS: SortCol[] = [
  { label: "Token", sort: "text" }, { label: "Locked (IST)", sort: "num" }, { label: "Conf", cls: "c", sort: "num" }, { label: "Lock MC", cls: "r", sort: "num" }, { label: "Peak", cls: "r", sort: "num" },
  { label: "Hit 2x (IST)", sort: "num" }, { label: "Milestones", sort: "num" }, { label: "Now MC", cls: "r", sort: "num" }, { label: "Now", cls: "r", sort: "num" }, { label: "Result", sort: "num" }, { label: "Links", cls: "r" },
];

function href(f: Filter, conf: ConfStep, dn: DnFilter, visibleOnly: boolean, mc: EntryBand, page = 1) {
  const p = new URLSearchParams();
  if (f !== "all") p.set("o", f);
  if (conf) p.set("conf", String(conf));
  if (dn !== "any") p.set("dn", dn);
  if (visibleOnly) p.set("scope", "visible");
  if (mc !== "any") p.set("mc", mc);
  if (page > 1) p.set("page", String(page));
  const q = p.toString();
  return q ? `/review?${q}` : "/review";
}

export default async function ReviewPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const f: Filter = FILTERS.includes(sp.o as Filter) ? (sp.o as Filter) : "all";
  const conf = confOf(sp.conf);
  const dn = dnFilterOf(sp.dn);
  const visibleOnly = sp.scope === "visible";
  const mc = entryBandOf(sp.mc);
  const db = await getDb();
  const [all, purged, captureCandidates] = await Promise.all([loadSharedLocks(), loadPurgeCounts(db).catch(() => null), loadCaptureCandidates(db)]);
  const visible = all.filter(isVisibleLock);
  const scoped = visibleOnly ? visible : all;
  const byConf = scoped.filter(r => (!conf || (r.lock?.conf ?? 0) >= conf) && matchesEntryBand(r.lock?.entry, mc));
  const filterReviews = dn === "any" ? {} : await loadDeepnetsReviews(db, byConf.map((r) => r.mint));
  const cohort = filterByDeepnets(byConf, filterReviews, dn);
  const s = reviewStats(cohort);
  const matches = (x: Filter) => cohort.filter((r) => x === "all" || (x === "excluded" ? !statsEligible(r) : statsEligible(r) && (x === "eligible" || r.outcome === x)));
  const window = pageWindow(matches(f), sp.page);
  const rows = window.rows;
  const reviews = dn === "any" ? await loadDeepnetsReviews(db, rows.map(r => r.mint)) : filterReviews;
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  return (
    <Shell current="review" updatedAt={`${istTime(now)} IST`}>
      <div className="page-h">
        <h1>Lock review</h1>
        <p className="dim">Lock performance from frozen entry MC. A recorded 2x remains a win; never hit 2x and now ≤0.15x entry or below $5K = lost. Open locks are not resolved.</p>
      </div>
      <section className="stats">
        <Stat label="Eligible locks" value={s.locks} sub={`${cohort.length} logs · ${cohort.length - s.locks} excluded`} />
        <Stat label="Hit 2x" value={s.win} sub={s.locks ? `${Math.round((s.win / s.locks) * 100)}% of locks` : undefined} />
        <Stat label="Resolved win rate" value={s.winRate != null ? `${Math.round(s.winRate * 100)}%` : "—"} sub={`${s.win} / ${s.win + s.loss} resolved · ${s.open} open`} />
        <Stat label="Lost" value={s.loss} sub={`${s.open} still open`} />
        <Stat label="Hit 3x / 5x / 10x" value={`${s.hit3x} / ${s.hit5x} / ${s.hit10x}`} sub="eligible locks" />
        <Stat label="Median peak" value={xs(s.medPeakX)} toneX={s.medPeakX} />
        <Stat label="Median now" value={xs(s.medNowX)} toneX={s.medNowX} />
        <Stat label="At or above lock" value={s.alive} sub="now ≥ 1x" />
      </section>
      <p className="note">Retained logs: {all.length} · visible in discovery: {visible.length} · below $5K: {all.length - visible.length}. Stats exclude re-locks and entries outside $11K–$600K or with unknown entry MC. Permanently purged locks are not in these metrics.</p>
      {purged && purged.rugged + purged.ranThenRugged > 0 ? <p className="dim purged-note">Purged under $5K: {purged.rugged} rugged, {purged.ranThenRugged} ran then rugged.</p> : null}
      <details className="card pad"><summary>Deepnets capture queue · {captureCandidates.length} eligible</summary><DeepnetsQueue candidates={captureCandidates} /></details>
      <div className="toolbar">
        <div className="seg" aria-label="Lock scope"><Chip href={href(f, conf, dn, false, mc)} on={!visibleOnly}>All retained</Chip><Chip href={href(f, conf, dn, true, mc)} on={visibleOnly}>Discovery-visible</Chip></div>
        <div className="tools">
          <div className="seg" aria-label="Lock confidence">{CONF_STEPS.map((c) => <Chip key={c} href={href(f, c, dn, visibleOnly, mc)} on={c === conf}>{c === 0 ? "Any conf" : `${c}+`}</Chip>)}</div>
          <div className="seg" aria-label="Deepnets">{DN_FILTERS.map((d) => <Chip key={d} href={href(f, conf, d, visibleOnly, mc)} on={d === dn}>{DN_FILTER_LABEL[d]}</Chip>)}</div>
        </div>
      </div>
      <EntryBands value={mc} href={band => href(f, conf, dn, visibleOnly, band)} />
      <div className="tabs" aria-label="Lock outcome">{FILTERS.map((x) => <Chip key={x} href={href(x, conf, dn, visibleOnly, mc)} on={x === f}>{F_LABEL[x]} <span className="cnt">{matches(x).length}</span></Chip>)}</div>
      <p className="note">Showing {rows.length} of {window.total} matching logs ({cohort.length} in cohort) · cards reflect the scope, confidence, entry MC and Deepnets filters, not the result tab.</p>
      <div className="tbl-wrap card">
        <SortTable wrap={null} cols={REVIEW_COLS} rows={rows.map((r): SortRow => ({
          key: r.mint,
          cls: !statsEligible(r) ? "muted" : undefined,
          cc: [undefined, "dim", undefined, "num", undefined, "dim", undefined, "num", undefined, undefined, undefined],
          cells: [
            <Link prefetch={false} key="t" href={`/tokens/${r.mint}`} className="tok"><Avatar src={r.image} label={r.symbol} size={28} /><span><b>{r.symbol}</b>{r.intel ? <Tag kind="intel">Intel</Tag> : null}{!statsEligible(r) ? <Tag kind="muted">{r.logOnly ? "log only" : r.relock ? "re-lock" : "out of band"}</Tag> : null}{!isVisibleLock(r) ? <Tag kind="dead">below $5K</Tag> : null}</span></Link>,
            istDateTime(r.lock?.at), <a key="c" href={`/tokens/${r.mint}#observations`} aria-label={`Lock confidence and observations for ${r.symbol}`}><ConfBadge conf={r.lock?.conf ?? null} title="Confidence at lock" /></a>, usd(r.lock?.entry), <XBadge key="p" x={r.peakX} />,
            r.hit2xAt ? istDateTime(r.hit2xAt) : r.outcome === "win" ? "yes" : "—", <PeakMilestones key="milestones" peak={r.peakX} />, usd(r.mcap), <GainPill key="n" x={r.nowX} />,
            <OutcomeTag key="o" outcome={r.outcome} />, <span key="l"><ExtLinks mint={r.mint} review={reviews[r.mint]} mentions />{r.lock && !reviews[r.mint] && r.status === "watching" && (r.mcap ?? 0) >= 5000 && <DeepnetsCaptureButton mint={r.mint} symbol={r.symbol} confidence={r.confidence} mc={r.mcap} />}</span>,
          ],
          sv: [r.symbol, r.lock?.at ?? null, r.lock?.conf ?? null, r.lock?.entry ?? null, r.peakX, r.hit2xAt ?? (r.outcome === "win" ? 0 : null), r.peakX, r.mcap, r.nowX, OUTCOME_RANK[r.outcome], null],
        }))} />
        {rows.length === 0 ? <div className="empty">No locks match.</div> : null}
      </div>
      <ListPager page={window.page} pages={window.pages} total={window.total} shown={rows.length} href={p => href(f, conf, dn, visibleOnly, mc, p)} />
    </Shell>
  );
}
