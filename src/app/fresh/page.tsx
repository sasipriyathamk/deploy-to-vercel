import { loadSharedLocks } from "@/lib/ui/lock-read-cache";
import { pageWindow } from "@/lib/ui/page-window";
import { ListPager } from "@/components/ui/list-pager";
import Link from "next/link";
import { DeepnetsCaptureButton } from "@/components/ui/deepnets-capture-button";
import { getDb } from "@/lib/db/index";
import { CONF_STEPS, statsEligible, isVisibleLock, type ConfStep } from "@/lib/ui/data";
import { istDateTime, istTime, usd, xs } from "@/lib/ui/format";
import {
  confOf, filterFresh, freshHref, freshStats, hit2xOf, lifeOf, freshRowFrom, migratedLabel, stageOf,
  type Life, type Stage,
} from "@/lib/ui/fresh";
import { SortTable, type SortCol, type SortRow } from "@/components/ui/sort-table";
import { Shell } from "@/components/ui/shell";
import { Avatar } from "@/components/ui/avatar";
import { Chip, ConfBadge, EntryBands, ExtLinks, GainPill, OutcomeTag, PeakMilestones, Stat, Tag, XBadge } from "@/components/ui/bits";
import { entryBandOf, matchesEntryBand, type EntryBand } from "@/lib/ui/entry-bands";
import { DN_FILTERS, DN_FILTER_LABEL, dnFilterOf, filterByDeepnets, type DnFilter } from "@/lib/ui/deepnets";
import { loadDeepnetsReviews } from "@/lib/ui/deepnets-data";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Fresh Tokens" };

const STAGE_LABEL: Record<Stage, string> = { all: "All", migrated: "Migrated", curve: "On curve" };
const LIFE_LABEL: Record<Life, string> = { all: "All", win: "Hit 2x", open: "Open", loss: "Lost" };

const COLS: SortCol[] = [
  { label: "Token", sort: "text" },
  { label: "Conf", cls: "c", sort: "num" },
  { label: "Lock MC", cls: "r", sort: "num" },
  { label: "Locked (IST)", sort: "num" },
  { label: "Migrated", sort: "num", title: "Time from lock to the new pool, or still on the curve" },
  { label: "Peak", cls: "r", sort: "num" },
  { label: "Now MC", cls: "r", sort: "num" },
  { label: "Now", cls: "r", sort: "num" },
  { label: "Milestones", sort: "num" },
  { label: "Result", sort: "num" },
  { label: "Links", cls: "r" },
];

export default async function FreshPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const stage = stageOf(sp.stage);
  const conf = confOf(sp.conf);
  const hit2x = hit2xOf(sp.hit2x);
  const life = lifeOf(sp.status);
  const dn = dnFilterOf(sp.dn);
  const visibleOnly = sp.scope === "visible";
  const mc = entryBandOf(sp.mc);
  const href = (over: Partial<{ stage: Stage; conf: ConfStep; hit2x: boolean; life: Life; dn: DnFilter; visibleOnly: boolean; mc: EntryBand }>) =>
    freshHref({ stage, conf, hit2x, life, dn, visibleOnly, mc, ...over });

  const db = await getDb();
  const allLocks = (await loadSharedLocks()).map(freshRowFrom);
  const retainedFresh = allLocks.filter(r => r.preGrad), retainedPost = allLocks.filter(r => !r.preGrad);
  const visible = allLocks.filter(isVisibleLock);
  const scoped = (r: import("@/lib/ui/fresh").FreshRow) => (!visibleOnly || isVisibleLock(r)) && (!conf || r.conf >= conf) && matchesEntryBand(r.entryMcap, mc);
  const fresh = retainedFresh.filter(scoped);
  const post = retainedPost.filter(scoped);
  const filterReviews = dn === "any" ? {} : await loadDeepnetsReviews(db, [...fresh, ...post].map((r) => r.mint));
  const cohort = filterByDeepnets(fresh, filterReviews, dn);
  const postCohort = filterByDeepnets(post, filterReviews, dn);
  const pre = freshStats(cohort);
  const after = freshStats(postCohort);
  const window = pageWindow(filterFresh(cohort, stage, 0, hit2x, life), sp.page);
  const rows = window.rows;
  const reviews = dn === "any" ? await loadDeepnetsReviews(db, rows.map(r => r.mint)) : filterReviews;
  const pageHref = (p: number) => href({}) + (href({}).includes("?") ? "&" : "?") + "page=" + p;
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();

  return (
    <Shell current="fresh" updatedAt={`${istTime(now)} IST`}>
      <div className="page-h">
        <h1>Fresh Tokens</h1>
        <p className="dim">Retained pre-graduation lock tags. Historical tags may be unverified; use the dedicated <Link href="/fresh/survival">Migration Survival audit</Link> for entry evidence, cooling and recovery.</p>
      </div>
      <section className="stats">
        <Stat label="Fresh eligible locks" value={pre.n} sub={`${cohort.length} logs · ${cohort.length - pre.n} excluded`} />
        <Stat label="Hit 2x" value={pre.hit2x} sub={`${pre.hit2xPct == null ? "—" : pre.hit2xPct + "%"} of eligible · other ${after.hit2xPct == null ? "—" : after.hit2xPct + "%"}`} />
        <Stat label="Hit 3x / 5x / 10x" value={`${pre.hit3x} / ${pre.hit5x} / ${pre.hit10x}`} sub={`4x: ${pre.hit4x}`} />
        <Stat label="Resolved win rate" value={pre.winRate == null ? "—" : `${Math.round(pre.winRate * 100)}%`} sub={`${pre.win} / ${pre.win + pre.loss} resolved · ${pre.open} open`} />
        <Stat label="Median peak" value={xs(pre.medPeakX)} sub={`post ${xs(after.medPeakX)}`} toneX={pre.medPeakX} />
        <Stat label="Migrated" value={pre.migratedPct == null ? "—" : `${pre.migratedPct}%`} sub={`${pre.migrated} of ${pre.n} eligible`} />
        <Stat label="Other eligible locks" value={after.n} sub={`${postCohort.length} logs · ${after.hit2x} hit 2x · ${after.loss} lost`} />
      </section>
      <p className="note">Retained logs: {allLocks.length} ({retainedFresh.length} fresh + {retainedPost.length} other) · discovery-visible: {visible.length}. Other = not marked pre-graduation. Stats exclude re-locks, invalid/out-of-band entry MC and permanently purged locks.</p>
      <div className="toolbar">
        <div className="seg" aria-label="Lock scope">
          <Chip href={href({ visibleOnly: false })} on={!visibleOnly}>All retained</Chip>
          <Chip href={href({ visibleOnly: true })} on={visibleOnly}>Discovery-visible</Chip>
        </div>
        <div className="tools">
          <div className="seg" aria-label="Confidence">
            {CONF_STEPS.map((c) => (
              <Chip key={c} href={href({ conf: c })} on={c === conf}>{c === 0 ? "Any" : `${c}+`}</Chip>
            ))}
          </div>

          <div className="seg" aria-label="Status">
            {LIVES.map((s) => (
              <Chip key={s} href={href({ life: s, hit2x: false })} on={s === (hit2x ? "win" : life)}>{LIFE_LABEL[s]}</Chip>
            ))}
          </div>
          <div className="seg" aria-label="Deepnets">
            {DN_FILTERS.map((d) => (
              <Chip key={d} href={href({ dn: d })} on={d === dn}>{DN_FILTER_LABEL[d]}</Chip>
            ))}
          </div>
        </div>
      </div>
      <EntryBands value={mc} href={band => href({ mc: band })} />
      <div className="tabs" aria-label="Migration">{STAGES_CHIPS(stage, 0, hit2x, life, cohort, href)}</div>
      <p className="note">Showing {rows.length} of {window.total} matching fresh logs ({cohort.length} in cohort) · cards reflect the scope, confidence, entry MC and Deepnets filters, not the migration or result tabs.</p>
      {rows.length === 0 ? (
        <div className="card empty">No tokens match this filter.</div>
      ) : (
        <>
          <div className="fresh-lock-table">
            <SortTable cols={COLS} rows={rows.map((r): SortRow => ({
              key: r.mint,
              cls: !statsEligible(r) ? "muted" : undefined,
              cc: [undefined, undefined, "num", "dim", undefined, undefined, "num", undefined, undefined, undefined, undefined],
              title: [undefined, "Confidence at lock", undefined, undefined, r.migratedAt ? new Date(r.migratedAt).toISOString() : r.migrated ? "Migration timestamp unavailable" : "Still on the bonding curve"],
              cells: [
                <Link prefetch={false} key="t" href={`/tokens/${r.mint}`} className="tok"><Avatar src={r.image} label={r.symbol} size={28} /><span><b>{r.symbol}</b><small>{r.name ?? ""}</small>{!statsEligible(r) && <Tag kind="muted">excluded</Tag>}{!isVisibleLock(r) && <Tag kind="dead">below $5K</Tag>}</span></Link>,
                <a key="c" href={`/tokens/${r.mint}#observations`} aria-label={`Lock confidence and observations for ${r.symbol}`}><ConfBadge conf={r.conf} title="Confidence at lock" /></a>,
                usd(r.entryMcap),
                istDateTime(r.lockAt),
                migratedLabel(r.migratedAt, r.lockAt, r.migrated),
                <XBadge key="p" x={r.peakX} />,
                usd(r.mcap), <GainPill key="n" x={r.nowX} />,
                <PeakMilestones key="b" peak={r.peakX} />,
                <OutcomeTag key="s" outcome={r.outcome} />,
                <span key="l"><ExtLinks mint={r.mint} review={reviews[r.mint]} mentions />{!reviews[r.mint] && r.status === "watching" && (r.mcap ?? 0) >= 5000 && <DeepnetsCaptureButton mint={r.mint} symbol={r.symbol} confidence={r.confidence} mc={r.mcap} />}</span>,
              ],
              sv: [r.symbol, r.conf, r.entryMcap, r.lockAt, r.migratedAt, r.peakX, r.mcap, r.nowX, r.peakX, r.outcome === "win" ? 2 : r.outcome === "open" ? 1 : 0, null],
            }))} />
          </div>
        </>
      )}
      <ListPager page={window.page} pages={window.pages} total={window.total} shown={rows.length} href={pageHref} />
    </Shell>
  );
}

function STAGES_CHIPS(stage: Stage, conf: ConfStep, hit2x: boolean, life: Life, all: import("@/lib/ui/fresh").FreshRow[], href: (o: Partial<{ stage: Stage }>) => string) {
  return (["all", "migrated", "curve"] as Stage[]).map((s) => (
    <Chip key={s} href={href({ stage: s })} on={s === stage}>
      {STAGE_LABEL[s]} <span className="cnt">{filterFresh(all, s, conf, hit2x, life).length}</span>
    </Chip>
  ));
}

const LIVES: Life[] = ["all", "win", "open", "loss"];
