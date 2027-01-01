import {readTokenIdentities} from "@/lib/ui/token-identity";
import {TokenIdentity} from "@/components/ui/token-identity";
import Link from "next/link";
import { ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpRight, BarChart3, Database, History, Search, ShieldCheck, Waves } from "lucide-react";
import { Shell } from "@/components/ui/shell";
import { loadHistory } from "@/lib/history/read";
import s from "./history.module.css";
import Surveillance from "./Surveillance";
import PatternRegistry from "./PatternRegistry";
import { patternOf, matchesPattern } from "@/lib/history/patterns";

export const preferredRegion = "sin1";
export const dynamic = "force-dynamic";
export const metadata = {
  title: "Historical Research · Keel",
  description: "Timestamped Solana token lock evidence, checkpoint returns and historical research coverage.",
};

type HistoryData = Awaited<ReturnType<typeof loadHistory>>;
type Row = HistoryData["rows"][number];
type Params = { [key: string]: string | string[] | undefined };
const PAGE_SIZE = 30;
const number = (value: number) => new Intl.NumberFormat("en-IN").format(value);
const percent = (n: number, d: number) => d ? (100 * n / d).toFixed(1) + "%" : "—";
const signed = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? "—" : (value > 0 ? "+" : "") + value.toFixed(1) + "%";
const money = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? "—" : "$" + new Intl.NumberFormat("en-US", {
  notation: value >= 1_000 ? "compact" : "standard",
  maximumFractionDigits: 2,
}).format(value);
const stamp = (value: string | null | undefined) => value && Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
}).format(new Date(value)) : "—";
const asString = (value: string | string[] | undefined) => typeof value === "string" ? value : "";
const cleanSearch = (value: string) => value.trim().slice(0, 90);
const tone = (value: number | null | undefined) => value == null ? s.muted : value > 0 ? s.positive : value < 0 ? s.negative : s.muted;

function Progress({ value, total }: { value: number; total: number }) {
  return <div className={s.track} role="progressbar" aria-label="Share" aria-valuemin={0} aria-valuemax={100} aria-valuenow={total ? Math.min(100, Math.max(0, 100 * value / total)) : 0}>
    <span style={{ width: percent(value, total) === "—" ? "0%" : percent(value, total) }} />
  </div>;
}

function Status({ value }: { value: string | null | undefined }) {
  if (!value) return <span className={s.muted}>Unreviewed</span>;
  const key = value.toLowerCase();
  return <span className={`${s.badge} ${key === "clean" ? s.clean : key === "risky" ? s.caution : key === "dangerous" ? s.danger : ""}`}>{value}</span>;
}

function Source({ origin }: { origin: string }) {
  return <span title={origin} className={s.source}>{({ "fragrant-voice-97386557": "Current · Dec 18", "spring-night-10471406": "Archive · Dec 17", "winter-hat-22866185": "Archive · Dec 15", "gentle-pine-36911440": "Archive · Dec 14", "patient-pine-09259648": "Archive · Dec 13", "delicate-truth-75582619": "Archive · Dec 10", "winter-bread-08177512": "Archive · Nov 18", "gentle-dream-30818462": "Archive · Dec 8" } as Record<string, string>)[origin] || origin.replaceAll("_", " ")}</span>;
}

function Token({ row }: { row: Row & {name?:string|null;image_url?:string|null} }) {
  return <div className={s.token}>
    <Link prefetch={false} href={"/tokens/" + encodeURIComponent(row.mint)} className={s.tokenName}><TokenIdentity row={row}/> <ArrowUpRight size={14} aria-hidden /></Link>
    <span className={s.mint} title={row.mint}>{row.mint}</span>
    <a className={s.external} href={"https://dexscreener.com/solana/" + encodeURIComponent(row.mint)} target="_blank" rel="noopener noreferrer">DEX <ArrowUpRight size={12} aria-hidden /></a>
  </div>;
}

function HorizonCards({ data }: { data: HistoryData }) {
  return <div className={s.horizons}>
    {data.horizons.map(h => <article key={h.hours} className={s.metricCard}>
      <div className={s.horizonTitle}><strong>{h.hours}h</strong><span>Checkpoint</span></div>
      <div className={s.large}>{percent(h.covered, h.eligible)}</div>
      <p>Coverage · {number(h.covered)} / {number(h.eligible)} due</p>
      <Progress value={h.covered} total={h.eligible} />
      <small className={s.muted}>{number(h.priceCount)} price · {number(h.marketCapCount)} MC proxy</small>
      <dl className={s.metrics}>
        <div><dt>Median return</dt><dd className={tone(h.medianPct)}>{signed(h.medianPct)}</dd></div>
        <div><dt>Above entry</dt><dd>{percent(h.positive, h.covered)} <small>({number(h.positive)})</small></dd></div>
        <div><dt>At least 2× at checkpoint</dt><dd>{percent(h.doubled, h.covered)} <small>({number(h.doubled)})</small></dd></div>
        <div><dt>Logged 2× by horizon</dt><dd>{h.milestoneHits} / {h.milestoneKnown}</dd></div>
        <div><dt>Quote tolerance</dt><dd>≤ {h.toleranceMinutes} min</dd></div>
      </dl>
    </article>)}
  </div>;
}

function GroupCards({ data }: { data: HistoryData }) {
  const reviewTotal = data.reviewedCount;
  return <div className={s.twoCol}>
    <article className={s.panel}>
      <header className={s.sectionHead}><div><h2><BarChart3 size={17} aria-hidden /> Confidence cohorts</h2><p>Recorded 2× milestones among qualifying unique mints with a supported milestone field.</p></div></header>
      {data.confidenceGroups.length ? <div className={s.groups}>
        {data.confidenceGroups.map(g => <div key={g.label} className={s.group}>
          <div><strong>{g.label}</strong><span>{number(g.doubles)} / {number(g.known)} <b>{percent(g.doubles, g.known)}</b></span></div>
          <Progress value={g.doubles} total={g.known} /><small className={s.muted}>{number(g.count)} qualifying · {number(g.count - g.known)} milestone unknown</small>
        </div>)}
      </div> : <p className={s.muted}>No qualifying cohorts yet.</p>}
      <p className={s.helper}>Recorded milestone counts are lower-bound observations. Monitoring durations vary.</p>
    </article>
    <article className={s.panel}>
      <header className={s.sectionHead}><div><h2><ShieldCheck size={17} aria-hidden /> Deepnets reviews</h2><p>{number(reviewTotal)} saved classifications. Aggregates only. Private notes are excluded.</p></div></header>
      <div className={s.reviewRows}>
        {data.deepnets.filter(g => g.status !== "unreviewed").map(g => <div key={g.status} className={s.reviewRow}>
          <div className={s.reviewHead}><Status value={g.status} /><span>{number(g.reviews)} saved · {number(g.eligible)} qualifying</span></div>
          <div className={s.reviewMetrics}>
            <div><small>Milestones</small><b>{g.doubles} / {g.milestoneKnown}</b><span>{percent(g.doubles, g.milestoneKnown)}</span></div>
            <div><small>At or before lock</small><b>{g.prelockDoubles} / {g.prelockKnown}</b><span>{percent(g.prelockDoubles, g.prelockKnown)} · {g.prelock} qualifying</span></div>
            <div><small>After lock</small><b>{g.retrospectiveDoubles} / {g.retrospectiveKnown}</b><span>{percent(g.retrospectiveDoubles, g.retrospectiveKnown)} · {g.retrospective} qualifying</span></div>
          </div>
        </div>)}
      </div>
      <p className={s.helper}>A review saved after a lock is retrospective context and cannot be treated as information known at entry.</p>
    </article>
  </div>;
}

function WavesSection({ data }: { data: HistoryData }) {
  const { secondWave } = data;
  return <article className={s.panel}>
    <header className={s.sectionHead}><div>
      <h2><Waves size={17} aria-hidden /> Second-wave research</h2>
      <p>Historical double, substantial pullback and a subsequent reclaim. This describes the observed sequence, not a new trade signal.</p>
    </div><span className={s.badge}>{number(secondWave.observed)} / {number(secondWave.eligible)} observed</span></header>
    {secondWave.examples.length ? <div className={s.waveGrid}>
      {secondWave.examples.map(row => <div className={s.waveCard} key={row.mint}>
        <Link prefetch={false} href={"/research/history?mint=" + encodeURIComponent(row.mint)} className={s.tokenName}>{row.symbol || "Token"} <ArrowUpRight size={14} /></Link>
        <small className={s.muted}>{row.basis} basis</small>
        <div className={s.wavePath}>
          <div><small>First peak</small><b className={tone(row.peakPct)}>{signed(row.peakPct)}</b><span>{stamp(row.peakAt)}</span></div>
          <div><small>Pullback</small><b className={s.negative}>{signed(row.drawdownPct)}</b><span>{stamp(row.pullbackAt)}</span></div>
          <div><small>Reclaim</small><b className={tone(row.recoveryPct)}>{signed(row.recoveryPct)}</b><span>{stamp(row.recoveryAt)}</span></div>
        </div>
      </div>)}
    </div> : <p className={s.muted}>No complete peak → pullback → recovery sequences have been observed in the available series.</p>}
    <p className={s.helper}>Observed quote series through seven days and before any subsequent lock. Sparse observations can miss the true high, low or recovery time. Research has not established a forward edge for this pattern.</p>
  </article>;
}

function EvidenceTable({ rows }: { rows: (Row & {name?:string|null;image_url?:string|null})[] }) {
  if (!rows.length) return <p className={s.emptyState}>No matching first locks. Try another token name or full mint.</p>;
  return <div className={s.evidenceWrap}>
    <table className={s.evidence}>
      <caption className={s.srOnly}>Earliest available lock evidence, checkpoint returns and recorded milestone</caption>
      <thead><tr><th>Token</th><th>First lock · IST</th><th>Entry MC</th><th>Confidence</th><th>1h</th><th>6h</th><th>24h</th><th>2× evidence</th><th>Deepnets</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.mint}>
        <td data-label="Token"><Token row={row} /></td>
        <td data-label="First lock · IST"><div>{stamp(row.lockedAt)}</div><Source origin={row.origin}/></td>
        <td data-label="Entry MC">{money(row.entryMc)}<small>Liquidity {money(row.entryLiquidity)}</small><small>{row.eligible ? "Qualifying lock" : "Outside cohort"}</small></td>
        <td data-label="Confidence"><b className={s.score}>{row.confidence ?? "—"}</b></td>
        {[1, 6, 24].map(hours => {
          const cp = row.checkpoints.find(c => c.hours === hours);
          return <td key={hours} data-label={hours + "h"} title={cp?.at ? stamp(cp.at) + " IST · " + (cp.basis || "basis unavailable") : "No qualifying observation"}>
            <b className={tone(cp?.pct)}>{cp?.eligible ? signed(cp.pct) : "—"}</b>
            {cp?.eligible ? cp?.pct == null && <small>No quote</small> : <small>Not due / excluded</small>}
            {cp?.basis && <small>{cp.basis}</small>}{cp?.at && <small>{stamp(cp.at)}</small>}
          </td>;
        })}
        <td data-label="2× evidence">{row.recordedDouble ? <div className={s.positive}><b>Recorded 2×</b><small>{stamp(row.hit2xAt)}</small></div> : <span className={s.muted}>{row.milestoneKnown ? "Unconfirmed" : "Field unavailable"}</span>}</td>
        <td data-label="Deepnets"><Status value={row.reviewStatus} />{row.reviewTiming && <small>{row.reviewTiming}</small>}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const exactMint = cleanSearch(asString(params.mint));
  const search = cleanSearch(asString(params.q) || exactMint);
  const status = asString(params.status);
  const candidate = patternOf(asString(params.pattern));
  const pattern = candidate?.evaluate ? candidate.id : "";
  let data: HistoryData;
  try {
    data = await loadHistory();
  } catch {
    return <Shell current="history"><section className={s.panel}><h1>Historical research</h1><p>Historical evidence is temporarily unavailable. The current monitoring system remains separate.</p><Link prefetch={false} href="/research/history">Retry history</Link></section></Shell>;
  }
  const matched = data.rows.filter(row => {
    const textMatch = exactMint && !asString(params.q) ? row.mint === exactMint : !search || row.mint.toLowerCase().includes(search.toLowerCase()) || (row.symbol || "").toLowerCase().includes(search.toLowerCase());
    return textMatch && (!pattern || matchesPattern(row, pattern)) && (status === "recorded" ? row.recordedDouble : status === "unconfirmed" ? row.eligible && !row.recordedDouble : status === "reviewed" ? !!row.reviewStatus : status === "qualifying" ? row.eligible : true);
  });
  const pages = Math.max(1, Math.ceil(matched.length / PAGE_SIZE));
  const requested = Number(asString(params.page) || "1");
  const page = Number.isSafeInteger(requested) ? Math.min(pages, Math.max(1, requested)) : 1;
  const start = (page - 1) * PAGE_SIZE;
  const displayed=matched.slice(start,start+PAGE_SIZE);
  const identities=await readTokenIdentities(displayed.map(r=>r.mint));
  const pageLink = (p: number) => "/research/history?" + new URLSearchParams({ ...(search ? { q: search } : {}), ...(status ? { status } : {}), ...(pattern ? { pattern } : {}), page: String(p) }).toString();

  return <Shell current="history">
    <div className={s.dash}>
      <header className={s.hero}>
        <div><div className={s.eyebrow}><History size={16} aria-hidden /> Keel research · Historical evidence</div>
          <h1>Lock performance</h1>
          <p>Stored lock timestamps, recorded confidence and measured follow-up quotes from the available Keel archives and current locks.</p>
        </div>
        <div className={s.heroActions}><Link prefetch={false} href="/research/recoveries" className={s.secondary}>Recovery study <Waves size={15} /></Link><Link prefetch={false} href="/desk" className={s.secondary}>Trader Desk <ArrowUpRight size={15} /></Link><a href="/research/history/export" className={s.primary}><ArrowDownToLine size={16} /> First-lock CSV</a><a href="/research/history/events" className={s.secondary}><ArrowDownToLine size={16} /> All lock events CSV</a></div>
      </header>
      <div className={s.timestamp}><Database size={15} aria-hidden /><span>Stored evidence · Generated {stamp(data.generatedAt)} IST · No live provider requests</span></div>
      <div className={s.stats}>
        {[
          { name: "Lock events", value: number(data.eventCount), hint: number(data.archiveEventCount) + " archived · " + number(data.currentEventCount) + " current" },
          { name: "Distinct mints", value: number(data.uniqueMints), hint: "Earliest available lock per mint" },
          { name: "Qualifying mints", value: number(data.eligibleCount), hint: "$11K–$600K · Confidence ≥80" },
          { name: "Recorded 2×", value: number(data.recordedDoubles), hint: percent(data.recordedDoubles, data.milestoneKnownCount) + " of " + number(data.milestoneKnownCount) + " supported" },
        ].map((k, i) => <article className={s.stat} key={k.name}><span>{k.name}</span><strong className={i === 3 ? s.positive : ""}>{k.value}</strong><small>{k.hint}</small></article>)}
      </div>
      <div className={s.notice}>
        <ShieldCheck size={21} aria-hidden /><p><b>Research evidence, with coverage visible.</b> Each return is a sampled price or market-cap change. No-record outcomes are unconfirmed. {number(data.milestoneUnknownCount)} qualifying mints lack a usable milestone field. These figures do not represent realized trading profit, execution after fees or guaranteed returns.</p>
      </div>
      <section className={s.section}>
        <div className={s.sectionHead}><div><h2>Standardized checkpoint results</h2><p>Returns relative to the earliest available lock in the qualifying cohort, with explicit observation coverage at each horizon.</p></div></div>
        <HorizonCards data={data} />
      </section>
      <PatternRegistry rows={data.rows} selected={pattern} />
      <GroupCards data={data} />
      <WavesSection data={data} />
      <Surveillance />
      <section className={s.panel} id="first-lock-evidence">
        <header className={s.sectionHead}><div><h2>First-lock evidence{pattern ? ` · ${pattern} ${candidate?.name}` : ""}</h2><p>Search by symbol or full mint. The first-lock CSV includes the recorded quote times and calculation basis. The all-events CSV retains subsequent lock records.</p></div><span className={s.badge}>{number(matched.length)} matched</span></header>
        <form className={s.filters} action="/research/history" method="get">
          {pattern && <input type="hidden" name="pattern" value={pattern} />}
          <label className={s.search}><Search size={18} aria-hidden /><input type="search" aria-label="Search symbol or mint" name="q" defaultValue={search} placeholder="Token symbol or mint" maxLength={90} /></label>
          <label><span className={s.srOnly}>Filter evidence</span><select aria-label="Filter evidence" name="status" defaultValue={status}>
            <option value="">All first locks</option><option value="qualifying">Qualifying cohort</option><option value="recorded">Recorded 2×</option><option value="unconfirmed">Unconfirmed qualifying</option><option value="reviewed">Deepnets reviewed</option>
          </select></label><button className={s.primary} type="submit">Search</button>{(search || status || pattern) && <Link prefetch={false} className={s.secondary} href="/research/history">Clear</Link>}
        </form>
        <EvidenceTable rows={displayed.map(r=>({...r,name:identities.get(r.mint)?.name,image_url:identities.get(r.mint)?.image_url}))} />
        <div className={s.pagination}><span>{matched.length ? `${number(start + 1)}–${number(Math.min(start + PAGE_SIZE, matched.length))} of ${number(matched.length)}` : "0 results"}</span>
          <div>{page > 1 ? <Link prefetch={false} href={pageLink(page - 1)} className={s.secondary} aria-label="Previous page"><ArrowLeft size={16} /></Link> : <button type="button" disabled className={s.secondary} aria-label="Previous page"><ArrowLeft size={16} /></button>}<span>Page {page} / {pages}</span>{page < pages ? <Link prefetch={false} href={pageLink(page + 1)} className={s.secondary} aria-label="Next page"><ArrowRight size={16} /></Link> : <button type="button" disabled className={s.secondary} aria-label="Next page"><ArrowRight size={16} /></button>}</div>
        </div>
      </section>
      <details className={s.panel} open>
        <summary>Methodology and data limitations</summary>
        <ul className={s.methodology}>
          <li><b>Unit of analysis.</b> Lock events retain their original timestamps. Comparative metrics use the earliest available lock per mint in a conservative confidence and entry market-cap cohort. Earlier history may be unavailable.</li>
          <li><b>Checkpoints.</b> Each due horizon uses the latest qualifying observation at or before the target time within the listed tolerance. Observation coverage is shown separately from return outcomes. Re-locks before a horizon censor that horizon.</li>
          <li><b>Basis.</b> Price is preferred. Market-cap movement is a proxy where the source supports that calculation. The evidence rows and CSV identify the basis for each checkpoint.</li>
          <li><b>Milestones.</b> Recorded first 2× timestamps represent retained evidence, potentially over different monitoring durations. Mints without a usable milestone field are excluded from the milestone denominator. The absence of a milestone does not establish failure.</li>
          <li><b>Deepnets timing.</b> Current saved ratings are separated by their observation timestamp relative to lock. These groups are exploratory and can reflect selection bias.</li>
          <li><b>Second wave.</b> A descriptive reconstruction of a 2× peak, a pullback of at least 40%, then reclaim of that peak. It supplies a case list for review and leaves the live score unchanged.</li>
        </ul>
      </details>
    </div>
  </Shell>;
}

