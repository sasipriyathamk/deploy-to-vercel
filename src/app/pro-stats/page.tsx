import { unstable_cache } from "next/cache";
import Link from "next/link";
import { Avatar } from "@/components/ui/avatar";
import { CopyAddress } from "./copy-address";
import { Shell } from "@/components/ui/shell";
import { getDb } from "@/lib/db";
import { HttpError } from "@/lib/http";
import { loadProStats, parseProStatsQuery, type ProStatsSummary } from "@/lib/pro-alerts/stats";
import { deepnetsToken, gmgnToken, istDateTime, short, usd, xs } from "@/lib/ui/format";
import { proSourceLabels } from "@/lib/pro-alerts/store";
import "./pro-stats.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Keel · PRO Stats" };

const GROUPS = { day: "Day (IST)", confidence: "Confidence", marketCap: "Entry market cap", age: "Token age at alert" };
const GROUP_SORTS = { bucket: "Group order", winRate: "Win rate", alerts: "Alerts", closed: "Closed", wins: "Wins", losses: "Losses", averageReturn: "Average return", profitFactor: "Profit factor" };
const TRADE_SORTS = {
  entryAt: "Alert time", confidence: "Confidence", marketCap: "Entry market cap", age: "Token age at alert",
  exitAt: "Exit time", return: "Exit return", peak: "Peak multiple", timeToPeak: "Time to peak", holdTime: "Hold time", outcome: "Outcome",
};
const OUTCOMES = { win: "Win", loss: "Loss", open: "Open", ambiguous: "Ambiguous", unpriced: "Unpriced", pending: "Pending" };
const DIRECTIONS = { desc: "High to low", asc: "Low to high" };
const count = (n: number) => n.toLocaleString("en-IN");
const percent = (n: number | null, signed = false) => n == null ? "—" :
  `${signed && n > 0 ? "+" : ""}${n.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`;
function duration(hours: number | null) {
  if (hours == null) return "—";
  const minutes = Math.round(hours * 60);
  if (minutes === 0) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${Math.floor(minutes / 1440)}d ${Math.floor(minutes % 1440 / 60)}h`;
}
const tone = (n: number | null) => n == null || n === 0 ? undefined : n > 0 ? "up" : "down";

function Select({ name, label, query, choices, fallback }: {
  name: string; label: string; query: URLSearchParams; choices: Record<string, string>; fallback: string;
}) {
  return <label>{label}<select name={name} defaultValue={query.get(name) ?? fallback}>
    {Object.entries(choices).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
  </select></label>;
}

function Filters({ query }: { query: URLSearchParams }) {
  return <form action="/pro-stats" className="card pro-stats-panel pro-stats-form">
    <div className="pro-stats-fields">
      <Select name="days" label="Alert window" query={query}
        choices={{ "": "All time", "1": "Last 24 hours", "7": "Last 7 days", "14": "Last 14 days", "30": "Last 30 days", "90": "Last 90 days" }} fallback="" />
      <Select name="coverage" label="Evidence filter" query={query} choices={{ all: "All sources", intel: "Keel Intel tokens", snapshot: "Token snapshots" }} fallback="all" />
      <Select name="group" label="Group by" query={query} choices={GROUPS} fallback="day" />
      <Select name="groupSort" label="Sort groups by" query={query} choices={GROUP_SORTS} fallback="bucket" />
      <Select name="groupOrder" label="Group metric order" query={query} choices={DIRECTIONS} fallback="desc" />
      <Select name="sort" label="Sort alerts by" query={query} choices={TRADE_SORTS} fallback="entryAt" />
      <Select name="order" label="Alert order" query={query} choices={DIRECTIONS} fallback="desc" />
    </div>
    <details open={["from", "to", "minConfidence", "maxConfidence", "minMarketCap", "maxMarketCap", "minAgeHours", "maxAgeHours", "outcome"].some((key) => query.has(key)) || undefined}>
      <summary>More filters</summary>
      <div className="pro-stats-fields">
        <label>From date (IST)<input type="date" name="from" defaultValue={query.get("from") ?? ""} /></label>
        <label>To date (IST)<input type="date" name="to" defaultValue={query.get("to") ?? ""} /></label>
        {[
          ["Confidence", "Confidence", 100, "1"], ["MarketCap", "Entry market cap (USD)", 1e15, "any"],
          ["AgeHours", "Token age at alert (hours)", 1e6, "any"],
        ].flatMap(([key, label, max, step]) => ["min", "max"].map((bound) => {
          const name = String(bound) + key;
          return <label key={name}>{bound === "min" ? "Min." : "Max."} {label}<input name={name} type="number"
            min={0} max={max} step={step} defaultValue={query.get(name) ?? ""} /></label>;
        }))}
      </div>
      <fieldset className="pro-stats-checks"><legend>Outcomes</legend>{Object.entries(OUTCOMES).map(([key, label]) =>
        <label key={key}><input name="outcome" type="checkbox" value={key} defaultChecked={query.getAll("outcome").includes(key)} /> {label}</label>)}</fieldset>
    </details>
    <div className="pro-stats-actions"><button>Apply filters</button><Link prefetch={false} href="/pro-stats">Reset</Link></div>
  </form>;
}

function Results({ data, query, offset, limit }: {
  data: Awaited<ReturnType<typeof loadProStats>>; query: URLSearchParams; offset: number; limit: number;
}) {
  const s = data.summary;
  const other = s.ambiguous + s.unpriced + s.pending;
  const metrics = [
    { label: "Paper win rate", value: percent(s.win_rate), detail: s.closed ? `${count(s.wins)} of ${count(s.closed)} closed` : "No closed trades", featured: true },
    { label: "PRO alerts", value: count(s.alerts), detail: `${count(s.open)} open · ${count(other)} unresolved` },
    { label: "Avg. exit return", value: percent(s.average_return_pct, true), detail: `${count(s.wins)} wins · ${count(s.losses)} losses`, tone: tone(s.average_return_pct) },
    { label: "Profit factor", value: s.profit_factor == null ? "—" : s.profit_factor.toFixed(2), detail: "Gross wins ÷ gross losses" },
    { label: "Avg. time to peak", value: duration(s.average_time_to_peak_hours), detail: `Avg. peak gain ${percent(s.average_peak_gain_pct, true)}` },
    { label: "Reached 2×", value: count(s.hit_2x), detail: "Across all selected alerts" },
  ];
  const href = (pageOffset: number) => {
    const next = new URLSearchParams(query);
    next.set("offset", String(pageOffset));
    return `/pro-stats?${next}`;
  };

  return <>
    <section className="pro-stats-metrics" aria-label="Performance summary">
      {metrics.map((m) => <article className="card pro-stats-metric" data-featured={m.featured} key={m.label}>
        <h2>{m.label}</h2><strong data-tone={m.tone}>{m.value}</strong><p>{m.detail}</p>
      </article>)}
    </section>
    <section className="card pro-stats-panel" aria-labelledby="pro-stats-coverage">
      <div className="pro-stats-section-head">
        <h2 id="pro-stats-coverage">Confidence 90+ coverage</h2>
        {data.lastSweepAt ? <span className="dim">Last sweep {istDateTime(new Date(data.lastSweepAt).getTime())} IST</span> : null}
      </div>
      <dl className="pro-stats-coverage">
        <div><dt>Found in storage</dt><dd>{count(s.alerts)}</dd></div>
        <div><dt>With qualifying snapshots</dt><dd>{count(s.snapshot_alerts)}</dd></div>
        <div><dt>In Keel Intel</dt><dd>{count(s.intel_alerts)}</dd></div>
        <div><dt>Outcomes processed</dt><dd>{count(s.indexed_alerts)} / {count(s.alerts)}</dd></div>
      </dl>
      {s.indexed_alerts < s.alerts ? <p className="dim">Qualifying tokens appear immediately. The backfill calculates their outcomes in batches.</p> : null}
    </section>
    <section className="card pro-stats-panel" aria-labelledby="pro-stats-groups">
      <h2 id="pro-stats-groups">Performance by {GROUPS[data.group].toLowerCase().replace("(ist)", "(IST)")}</h2>
      {data.groups.length ? <div className="pro-stats-table" role="region" aria-label="Grouped performance" tabIndex={0}>
        <table><thead><tr>{["Group", "Alerts", "Wins", "Losses", "Open", "Win rate", "Avg. exit", "Avg. time to peak"].map((label) => <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{data.groups.map((g: ProStatsSummary & { bucket: string }) => <tr key={g.bucket}>
            <th scope="row">{g.bucket}</th><td>{count(g.alerts)}</td><td data-tone="up">{count(g.wins)}</td>
            <td data-tone="down">{count(g.losses)}</td><td>{count(g.open)}</td><td>
              <div className="pro-stats-rate">{percent(g.win_rate)}{g.win_rate != null ? <span aria-hidden="true"><i style={{ width: `${g.win_rate}%` }} /></span> : null}</div>
            </td><td data-tone={tone(g.average_return_pct)}>{percent(g.average_return_pct, true)}</td><td>{duration(g.average_time_to_peak_hours)}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="dim">No alerts match these filters.</p>}
    </section>
    <section className="card pro-stats-panel" aria-labelledby="pro-stats-alerts">
      <div className="pro-stats-section-head"><h2 id="pro-stats-alerts">Alert history</h2>
        <span className="dim">{data.trades.length ? `${count(offset + 1)}–${count(offset + data.trades.length)} of ${count(s.alerts)}` : `${count(s.alerts)} alerts`}</span>
      </div>
      {data.trades.length ? <div className="pro-stats-table pro-alert-table" role="region" aria-label="Alert history" tabIndex={0}>
        <table><thead><tr>{["Token", "Alert (IST)", "Market cap", "Result", "Peak"].map((label) => <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{data.trades.map((t) => {
            const name = t.name || t.symbol || short(t.mint);
            const mint = encodeURIComponent(t.mint);
            const evidence = proSourceLabels[t.source] ?? t.source;
            return <tr key={t.mint}>
              <th scope="row">
                <div className="pro-alert-token">
                  <Avatar key={t.image_url} src={t.image_url} label={t.symbol || name} size={32} />
                  <div className="pro-alert-identity">
                    <div className="pro-alert-name">
                      {t.in_directory
                        ? <Link href={`/tokens/${mint}`} title={name} prefetch={false}>{name}</Link>
                        : <a href={gmgnToken(mint)} title={name} target="_blank" rel="noreferrer">{name}</a>}
                      {t.symbol && t.symbol !== name ? <small title={t.symbol}>{t.symbol}</small> : null}
                    </div>
                    <div className="pro-alert-links">
                      <CopyAddress key={t.mint} name={name} mint={t.mint} />
                      <a href={gmgnToken(mint)} target="_blank" rel="noreferrer" aria-label={`Open ${name} on GMGN`}>GMGN</a>
                      <a href={deepnetsToken(mint)} target="_blank" rel="noreferrer" aria-label={`Open ${name} on Deepnets`}>Deepnets</a>
                    </div>
                  </div>
                </div>
              </th>
              <td>
                <span className="pro-alert-confidence" title={`Confidence • ${evidence}`}>{t.confidence}</span>
                <small>{istDateTime(Date.parse(t.entry_at))}</small>
                <small title={`Age at alert ${duration(t.age_hours)}`}>
                  {evidence}{t.in_intel && t.source !== "intel" ? " · Keel Intel" : ""}
                </small>
              </td>
              <td>
                <span>{usd(t.entry_mcap)} <small className="pro-alert-inline">entry</small></span>
                <small>{usd(t.latest_mcap)} now</small>
              </td>
              <td>
                <span className="pro-stats-status" data-tone={t.outcome === "win" ? "up" : t.outcome === "loss" ? "down" : undefined}>{OUTCOMES[t.outcome]}</span>
                {t.return_pct != null ? <small data-tone={tone(t.return_pct)}>{percent(t.return_pct, true)} exit</small> : null}
              </td>
              <td><span>{xs(t.peak_multiple)}</span><small>{duration(t.time_to_peak_hours)}</small></td>
            </tr>;
          })}</tbody>
        </table>
      </div> : <p className="dim">{s.alerts ? "No alerts on this page." : "No alerts match these filters."}</p>}
      {offset > 0 || data.nextOffset != null ? <nav className="pro-stats-actions" aria-label="Alert pages">
        {offset > 0 ? <Link href={href(Math.max(0, offset - limit))} prefetch={false}>Previous</Link> : null}
        {data.nextOffset != null ? <Link href={href(data.nextOffset)} prefetch={false}>Next</Link> : null}
      </nav> : null}
    </section>
  </>;
}

const defaultStats = unstable_cache(async () => loadProStats(await getDb(), parseProStatsQuery(new URLSearchParams())), ["keel-pro-default-v1"], { revalidate: 30 });

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const item of Array.isArray(value) ? value : [value]) if (item?.trim()) query.append(key, item);
  }
  let options: ReturnType<typeof parseProStatsQuery> | undefined;
  let error: string | undefined;
  try { options = parseProStatsQuery(query); }
  catch (cause) { if (!(cause instanceof HttpError)) throw cause; error = cause.message; }
  const data = options ? (query.size === 0 ? await defaultStats() : await loadProStats(await getDb(), options)) : null;
  return <Shell current="pro-stats"><div className="pro-stats">
    <header className="pro-stats-title"><h1>PRO Stats</h1>
      <p>Paper outcomes for PRO alerts. The first observed exit sets the result at 2× entry or a 90% drop. Win rate uses closed trades. This is a separate 90+ alert cohort, not the Conf80 lock win rate in Review.</p>
    </header>
    <Filters query={query} />
    {error ? <p className="card pro-stats-panel" role="alert">{error}</p> : null}
    {data && options ? <Results data={data} query={query} offset={options.offset} limit={options.limit} /> : null}
  </div></Shell>;
}
