import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { confOf, CONF_STEPS, loadReview, reviewStats, type ConfStep, type Outcome } from "@/lib/ui/data";
import { istDateTime, istTime, usd, xs } from "@/lib/ui/format";
import { loadPurgeCounts } from "@/lib/purge/sub5k";
import { Shell } from "@/components/ui/shell";
import { Avatar } from "@/components/ui/avatar";
import { Chip, ConfBadge, ExtLinks, GainPill, Stat, Tag, XBadge } from "@/components/ui/bits";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Review" };

type Filter = "all" | Outcome;
const FILTERS: Filter[] = ["all", "win", "open", "loss"];
const F_LABEL: Record<Filter, string> = { all: "All", win: "Hit 2x", open: "Open", loss: "Lost" };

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
      <div className="toolbar">
        <div className="tabs">{FILTERS.map((x) => <Chip key={x} href={href(x, conf)} on={x === f}>{F_LABEL[x]} <span className="cnt">{x === "all" ? byConf.length : byConf.filter((r) => r.outcome === x).length}</span></Chip>)}</div>
        <div className="seg">{CONF_STEPS.map((c) => <Chip key={c} href={href(f, c)} on={c === conf}>{c === 0 ? "Any conf" : `${c}+`}</Chip>)}</div>
      </div>
      <div className="tbl-wrap card">
        <table className="tbl">
          <thead>
            <tr><th>Token</th><th>Locked (IST)</th><th className="c">Conf</th><th className="r">Lock MC</th><th className="r">Peak</th><th>Hit 2x</th><th className="r">Now MC</th><th className="r">Now</th><th>Result</th><th className="r">Links</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.mint} className={r.logOnly ? "muted" : undefined}>
                <td><Link href={`/tokens/${r.mint}`} className="tok"><Avatar src={r.image} label={r.symbol} size={28} /><span><b>{r.symbol}</b>{r.intel ? <Tag kind="intel">Intel</Tag> : null}{r.logOnly ? <Tag kind="muted">log only</Tag> : null}</span></Link></td>
                <td className="dim">{istDateTime(r.lock?.at)}</td>
                <td className="c"><ConfBadge conf={r.lock?.conf ?? null} title="Confidence at lock" /></td>
                <td className="r num">{usd(r.lock?.entry)}</td>
                <td className="r"><XBadge x={r.peakX} /></td>
                <td className="dim">{r.hit2xAt ? istTime(r.hit2xAt) : r.outcome === "win" ? "yes" : "—"}</td>
                <td className="r num">{usd(r.mcap)}</td>
                <td className="r"><GainPill x={r.nowX} /></td>
                <td><Tag kind={r.outcome}>{r.outcome === "win" ? "2x win" : r.outcome === "loss" ? "lost" : "open"}</Tag></td>
                <td className="r"><ExtLinks mint={r.mint} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 ? <div className="empty">No locks match.</div> : null}
      </div>
    </Shell>
  );
}
