import Link from "next/link";
import { unstable_cache } from "next/cache";
import { AppNav } from "@/components/app-nav";
import { ConfidenceBadge } from "@/components/token-confidence";
import { getDb } from "@/lib/db/index";
import { compactUsd, fmtTime, shortAddress, signedPct } from "@/lib/format";
import {
  CONFIDENCE_PAGE_SIZE, CONFIDENCE_RANGES, MARKET_CAP_RANGES,
  parseConfidenceSearch, searchConfidence, SORT_OPTIONS,
} from "@/lib/tokens/confidence-search";

export const dynamic = "force-dynamic";
export const metadata = { title: "Confidence Explorer · Keel" };

const presets = [
  ["Reached 2×", "minPeakGain=100&sort=peakGain"],
  ["Above entry now", "minGain=0.01&sort=gain"],
  ["50%+ below peak", "minDrawdown=50&sort=drawdown"],
  ["2× peak, now below entry", "minPeakGain=100&maxGain=-0.01&sort=drawdown"],
] as const;
const performanceBounds = [
  ["minGain", "Min gain (%)"], ["maxGain", "Max gain (%)"],
  ["minPeakGain", "Min peak gain (%)"], ["maxPeakGain", "Max peak gain (%)"],
  ["minDrawdown", "Min drawdown (%)"], ["maxDrawdown", "Max drawdown (%)"],
] as const;
const getDefaultResults = unstable_cache(async () => searchConfidence(await getDb(), parseConfidenceSearch({})),
  ["confidence-explorer-default-v2"], { revalidate: 15 });

function returnValue(value: number | null) {
  return <span className={value == null ? undefined : value > 0 ? "k-explorer-up" : value < 0 ? "k-explorer-down" : undefined}>{signedPct(value)}</span>;
}

export default async function ConfidenceExplorer({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const filters = parseConfidenceSearch(params);
  const { total, rows } = Object.keys(params).length === 0
    ? await getDefaultResults()
    : await searchConfidence(await getDb(), filters);
  const pages = Math.ceil(total / CONFIDENCE_PAGE_SIZE);

  function explorerHref(page: number, sort?: typeof filters.sort, direction?: typeof filters.direction) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (key === "page" || value === undefined) continue;
      for (const entry of [value].flat()) query.append(key, entry);
    }
    if (page > 1) query.set("page", String(page));
    if (sort) query.set("sort", sort);
    if (direction) query.set("dir", direction);
    return `/tokens/confidence?${query}`;
  }

  function sortHeading(label: string, key: typeof filters.sort) {
    const selected = filters.sort === key;
    const direction = selected && filters.direction === "desc" ? "asc" : "desc";
    return <th aria-sort={selected ? (filters.direction === "asc" ? "ascending" : "descending") : undefined}>
      <Link prefetch={false} href={explorerHref(1, key, direction)}>{label} <span aria-hidden="true">{selected ? filters.direction === "asc" ? "↑" : "↓" : "↕"}</span></Link>
    </th>;
  }

  return (
    <main className="k-page k-confidence-explorer">
      <header className="k-head">
        <div><div className="k-brand">Keel</div><h1>Confidence Explorer</h1></div>
        <AppNav current="tokens" />
      </header>
      <div className="k-explorer-intro">
        <b>{total.toLocaleString("en-IN")} matching tokens</b>
        <p>One row per mint, showing the latest observation that matches both filters. If a token has no confidence log, it uses the latest available reading.</p>
      </div>

      <form className="k-explorer-filter" method="get">
        <nav className="k-explorer-presets" aria-label="Saved comparison views">
          {presets.map(([label, query]) => <Link key={label} prefetch={false} href={`/tokens/confidence?${query}`}>{label}</Link>)}
        </nav>
        <fieldset>
          <legend>Confidence ranges</legend>
          <div className="k-explorer-options">
            {CONFIDENCE_RANGES.map((range) => (
              <label key={range.id}><input name="confidence" type="checkbox" value={range.id} defaultChecked={filters.confidence.includes(range.id)} />{range.label}</label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Market-cap ranges</legend>
          <div className="k-explorer-options k-explorer-caps">
            {MARKET_CAP_RANGES.map((range) => (
              <label key={range.id}><input name="cap" type="checkbox" value={range.id} defaultChecked={filters.caps.includes(range.id)} />{range.label}</label>
            ))}
          </div>
        </fieldset>
        <details open={[filters.minConfidence, filters.maxConfidence, filters.minCap, filters.maxCap, filters.minLatestCap, filters.maxLatestCap].some((v) => v !== undefined) || undefined}>
          <summary>Custom bounds</summary>
          <div className="k-explorer-bounds">
            <label>Min confidence<input type="number" name="minConfidence" min="0" max="100" defaultValue={filters.minConfidence} /></label>
            <label>Max confidence<input type="number" name="maxConfidence" min="0" max="100" defaultValue={filters.maxConfidence} /></label>
            <label>Min matched MC ($)<input type="number" name="minCap" min="0" step="any" defaultValue={filters.minCap} /></label>
            <label>Max matched MC ($)<input type="number" name="maxCap" min="0" step="any" defaultValue={filters.maxCap} /></label>
            <label>Min latest MC ($)<input type="number" name="minLatestCap" min="0" step="any" defaultValue={filters.minLatestCap} /></label>
            <label>Max latest MC ($)<input type="number" name="maxLatestCap" min="0" step="any" defaultValue={filters.maxLatestCap} /></label>
          </div>
        </details>
        <details open={performanceBounds.some(([name]) => filters[name] !== undefined) || undefined}>
          <summary>Gain, peak and drawdown filters</summary>
          <div className="k-explorer-bounds">
            {performanceBounds.map(([name, label]) => (
              <label key={name}>{label}<input type="number" name={name} step="any" min={name.endsWith("Gain") && !name.includes("Peak") ? -100 : 0}
                max={name.includes("Drawdown") ? 100 : undefined} defaultValue={filters[name]} /></label>
            ))}
          </div>
          <p className="k-explorer-metric-note">Gain and peak gain use the matched market cap as entry. Drawdown is the percentage below the observed post-entry peak. Missing values are excluded when you apply a range.</p>
        </details>
        <div className="k-explorer-actions">
          <input type="search" name="q" aria-label="Token name or mint" placeholder="Token or mint address" defaultValue={filters.query} />
          <select name="sort" aria-label="Sort matches" defaultValue={filters.sort}>
            {SORT_OPTIONS.map(([id, label]) => <option value={id} key={id}>{label}</option>)}
          </select>
          <select name="dir" aria-label="Sort direction" defaultValue={filters.direction}>
            <option value="desc">High to low / newest</option><option value="asc">Low to high / oldest</option>
          </select>
          <button type="submit">Apply filters</button>
          <Link href="/tokens/confidence">Reset</Link>
        </div>
      </form>

      {rows.length ? <div className="k-explorer-table" role="region" aria-label="Matched token observations" tabIndex={0}>
        <table>
          <thead><tr><th>Token</th>{sortHeading("Matched confidence", "confidence")}{sortHeading("Matched MC", "mcap")}
            {sortHeading("Gain", "gain")}{sortHeading("Peak gain", "peakGain")}{sortHeading("Drawdown", "drawdown")}{sortHeading("Peak MC", "peakMcap")}
            {sortHeading("Observation (IST)", "recent")}{sortHeading("Latest confidence", "latestConfidence")}{sortHeading("Latest MC", "latestMcap")}<th>Market</th>
          </tr></thead>
          <tbody>{rows.map((row) => (
            <tr key={row.mint}>
              <th scope="row">
                <div className="k-explorer-token">
                  {row.imageUrl
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={row.imageUrl} width={28} height={28} loading="lazy" decoding="async" referrerPolicy="no-referrer" alt="" />
                    : <span aria-hidden="true">{(row.symbol ?? row.name ?? row.mint).slice(0, 1).toUpperCase()}</span>}
                  <div><Link prefetch={false} href={`/tokens/${row.mint}`}>{row.symbol ?? row.name ?? shortAddress(row.mint)}</Link><small>{shortAddress(row.mint)}</small></div>
                </div>
              </th>
              <td><ConfidenceBadge value={row.confidence} /></td>
              <td><strong>{compactUsd(row.mcap)}</strong></td>
              <td>{returnValue(row.gain)}</td>
              <td>{returnValue(row.peakGain)}</td>
              <td>{row.drawdown == null ? "—" : <span className={row.drawdown > 0 ? "k-explorer-down" : undefined}>{row.drawdown.toFixed(1)}%</span>}</td>
              <td>{compactUsd(row.peakMcap)}</td>
              <td>{row.at ? fmtTime(row.at) : "Time unavailable"}<small className={row.source === "Latest available" ? "k-explorer-fallback" : ""}>{row.source}</small></td>
              <td><ConfidenceBadge value={row.latestConfidence} /></td>
              <td>{compactUsd(row.latestMcap)}</td>
              <td><a href={`https://gmgn.ai/sol/token/${encodeURIComponent(row.mint)}`} target="_blank" rel="noreferrer">GMGN</a></td>
            </tr>
          ))}</tbody>
        </table>
      </div> : <p className="k-explorer-empty">{total ? "No matches on this page." : "No observations match these filters."}</p>}
      {pages > 1 && <nav className="k-explorer-pages" aria-label="Confidence result pages">
        {filters.page > 1 && <Link prefetch={false} href={explorerHref(filters.page - 1)}>Previous</Link>}
        <span>Page {filters.page} of {pages}</span>
        {filters.page < pages && <Link prefetch={false} href={explorerHref(filters.page + 1)}>Next</Link>}
      </nav>}
    </main>
  );
}
