import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { CONF_STEPS, type ConfStep } from "@/lib/ui/data";
import { istDateTime, istTime, usd } from "@/lib/ui/format";
import {
  confOf, filterFresh, freshHref, freshStats, hit2xOf, lifeOf, loadFresh, migratedLabel, stageOf,
  type Life, type Stage,
} from "@/lib/ui/fresh";
import { SortTable, type SortCol, type SortRow } from "@/components/ui/sort-table";
import { Shell } from "@/components/ui/shell";
import { Avatar } from "@/components/ui/avatar";
import { Chip, ConfBadge, ExtLinks, Stat, Tag, XBadge } from "@/components/ui/bits";
import { DN_FILTERS, DN_FILTER_LABEL, dnFilterOf, filterByDeepnets, type DnFilter } from "@/lib/ui/deepnets";
import { loadDeepnetsReviews } from "@/lib/ui/deepnets-data";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Fresh Tokens" };

const STAGE_LABEL: Record<Stage, string> = { all: "All", migrated: "Migrated", curve: "On curve" };
const LIFE_LABEL: Record<Life, string> = { all: "All", alive: "Alive", dead: "Dead" };

const COLS: SortCol[] = [
  { label: "Token", sort: "text" },
  { label: "Conf", cls: "c", sort: "num" },
  { label: "Entry", cls: "r", sort: "num" },
  { label: "Lock (IST)", sort: "num" },
  { label: "Migrated", sort: "num", title: "Time from lock to the new pool, or still on the curve" },
  { label: "Peak", cls: "r", sort: "num" },
  { label: "Now", cls: "r", sort: "num" },
  { label: "2x / 4x", sort: "num" },
  { label: "Status", sort: "num" },
  { label: "Links", cls: "r" },
];

export default async function FreshPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const stage = stageOf(sp.stage);
  const conf = confOf(sp.conf);
  const hit2x = hit2xOf(sp.hit2x);
  const life = lifeOf(sp.status);
  const dn = dnFilterOf(sp.dn);
  const href = (over: Partial<{ stage: Stage; conf: ConfStep; hit2x: boolean; life: Life; dn: DnFilter }>) =>
    freshHref({ stage, conf, hit2x, life, dn, ...over });

  const db = await getDb();
  const { fresh, post } = await loadFresh(db);
  const pre = freshStats(fresh);
  const after = freshStats(post);
  const filtered = filterFresh(fresh, stage, conf, hit2x, life);
  const reviews = await loadDeepnetsReviews(db, filtered.map((r) => r.mint));
  const rows = filterByDeepnets(filtered, reviews, dn);
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();

  return (
    <Shell current="fresh" updatedAt={`${istTime(now)} IST`}>
      <div className="page-h">
        <h1>Fresh Tokens</h1>
        <p className="dim">Tokens Keel first saw and locked while they were still on the bonding curve. Gains are vs the lock entry MC.</p>
      </div>
      <section className="stats">
        <Stat label="Fresh locks" value={pre.n} sub="before migration" />
        <Stat label="Hit 2x" value={pre.hit2xPct != null ? `${pre.hit2xPct}%` : "—"} sub={`${pre.hit2x} of ${pre.n} · post-mig ${after.hit2xPct ?? "—"}%`} />
        <Stat label="Hit 4x" value={pre.hit4xPct != null ? `${pre.hit4xPct}%` : "—"} sub={`${pre.hit4x} of ${pre.n} · post-mig ${after.hit4xPct ?? "—"}%`} />
        <Stat label="Median peak" value={pre.medPeakX != null ? `${pre.medPeakX >= 10 ? pre.medPeakX.toFixed(1) : pre.medPeakX.toFixed(2)}x` : "—"} sub={`post-mig ${after.medPeakX != null ? (after.medPeakX >= 10 ? after.medPeakX.toFixed(1) : after.medPeakX.toFixed(2)) + "x" : "—"}`} toneX={pre.medPeakX} />
        <Stat label="Migrated" value={pre.migratedPct != null ? `${pre.migratedPct}%` : "—"} sub={`${pre.migrated} now have a pool`} />
        <Stat label="Post-mig locks" value={after.n} sub={`${after.hit2xPct ?? "—"}% 2x · ${after.deadPct ?? "—"}% dead`} />
      </section>
      <p className="dim purged-note">Tokens under $5K are hidden, and purged locks are gone, so these numbers can look a little better than the full set.</p>
      <div className="toolbar">
        <div className="tabs" aria-label="Migration">
          {STAGES_CHIPS(stage, conf, hit2x, life, fresh, href)}
        </div>
        <div className="tools">
          <div className="seg" aria-label="Confidence">
            {CONF_STEPS.map((c) => (
              <Chip key={c} href={href({ conf: c })} on={c === conf}>{c === 0 ? "Any" : `${c}+`}</Chip>
            ))}
          </div>
          <div className="seg" aria-label="Hit 2x">
            <Chip href={href({ hit2x: false })} on={!hit2x}>All</Chip>
            <Chip href={href({ hit2x: true })} on={hit2x}>Hit 2x</Chip>
          </div>
          <div className="seg" aria-label="Status">
            {LIVES.map((s) => (
              <Chip key={s} href={href({ life: s })} on={s === life}>{LIFE_LABEL[s]}</Chip>
            ))}
          </div>
          <div className="seg" aria-label="Deepnets">
            {DN_FILTERS.map((d) => (
              <Chip key={d} href={href({ dn: d })} on={d === dn}>{DN_FILTER_LABEL[d]}</Chip>
            ))}
          </div>
        </div>
      </div>
      <p className="note">Showing {rows.length} of {fresh.length}.</p>
      {rows.length === 0 ? (
        <div className="card empty">No tokens match this filter.</div>
      ) : (
        <>
          <div className="fresh-tbl">
            <SortTable cols={COLS} rows={rows.map((r): SortRow => ({
              key: r.mint,
              cc: [undefined, undefined, "num", "dim", undefined, undefined, undefined, undefined, undefined, undefined],
              title: [undefined, "Confidence at lock", undefined, undefined, r.migratedAt ? new Date(r.migratedAt).toISOString() : "Still on the bonding curve"],
              cells: [
                <Link key="t" href={`/tokens/${r.mint}`} className="tok"><Avatar src={r.image} label={r.symbol} size={28} /><span><b>{r.symbol}</b><small>{r.name ?? ""}</small></span></Link>,
                <a key="c" href={`/tokens/${r.mint}#observations`} aria-label={`Lock confidence and observations for ${r.symbol}`}><ConfBadge conf={r.conf} title="Confidence at lock" /></a>,
                usd(r.entryMcap),
                `${istDateTime(r.lockAt)} IST`,
                migratedLabel(r.migratedAt, r.lockAt),
                <XBadge key="p" x={r.peakX} />,
                <XBadge key="n" x={r.nowX} />,
                <span key="b" className="badges">{r.hit2x ? <Tag kind="win">2x</Tag> : null}{r.hit4x ? <Tag kind="win">4x</Tag> : r.hit2x ? null : "—"}</span>,
                <Tag key="s" kind={r.dead ? "dead" : "open"}>{r.dead ? "dead" : "alive"}</Tag>,
                <ExtLinks key="l" mint={r.mint} review={reviews[r.mint]} />,
              ],
              sv: [r.symbol, r.conf, r.entryMcap, r.lockAt, r.migratedAt, r.peakX, r.nowX, r.hit4x ? 2 : r.hit2x ? 1 : 0, r.dead ? 0 : 1, null],
            }))} />
          </div>
          <div className="cards fresh-cards">
            {rows.map((r) => (
              <article key={r.mint} className="card tcard">
                <Link href={`/tokens/${r.mint}`} className="tcard-main">
                  <Avatar src={r.image} label={r.symbol} size={44} />
                  <span className="tcard-id"><span className="sym">{r.symbol}</span><span className="nm">{r.name ?? "—"}</span></span>
                  <span className="tcard-mc"><XBadge x={r.nowX} /><span className="dim">peak <XBadge x={r.peakX} /></span></span>
                </Link>
                <div className="tcard-meta">
                  <a href={`/tokens/${r.mint}#observations`} aria-label={`Lock confidence and observations for ${r.symbol}`}><ConfBadge conf={r.conf} title="Confidence at lock" /></a>
                  {r.hit2x ? <Tag kind="win">2x</Tag> : null}
                  {r.hit4x ? <Tag kind="win">4x</Tag> : null}
                  <Tag kind={r.dead ? "dead" : "open"}>{r.dead ? "dead" : "alive"}</Tag>
                </div>
                <div className="tcard-foot">
                  <span className="dim">{usd(r.entryMcap)} · {istDateTime(r.lockAt)} IST · {migratedLabel(r.migratedAt, r.lockAt)}</span>
                  <ExtLinks mint={r.mint} review={reviews[r.mint]} />
                </div>
              </article>
            ))}
          </div>
        </>
      )}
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

const LIVES: Life[] = ["all", "alive", "dead"];
