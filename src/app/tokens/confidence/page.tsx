import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { ConfidenceBadge } from "@/components/token-confidence";
import { getDb } from "@/lib/db/index";
import { compactUsd, fmtTime, shortAddress } from "@/lib/format";
import {
  CONFIDENCE_PAGE_SIZE, CONFIDENCE_RANGES, MARKET_CAP_RANGES,
  parseConfidenceSearch, searchConfidence, SORT_OPTIONS,
} from "@/lib/tokens/confidence-search";

export const dynamic = "force-dynamic";
export const metadata = { title: "Confidence Explorer · Keel" };

export default async function ConfidenceExplorer({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const filters = parseConfidenceSearch(params);
  const { total, rows } = await searchConfidence(await getDb(), filters);
  const pages = Math.ceil(total / CONFIDENCE_PAGE_SIZE);

  function pageHref(page: number) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (key === "page" || value === undefined) continue;
      for (const entry of [value].flat()) query.append(key, entry);
    }
    query.set("page", String(page));
    return `/tokens/confidence?${query}`;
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
        <details open={[filters.minConfidence, filters.maxConfidence, filters.minCap, filters.maxCap].some((v) => v !== undefined) || undefined}>
          <summary>Custom bounds</summary>
          <div className="k-explorer-bounds">
            <label>Min confidence<input type="number" name="minConfidence" min="0" max="100" defaultValue={filters.minConfidence} /></label>
            <label>Max confidence<input type="number" name="maxConfidence" min="0" max="100" defaultValue={filters.maxConfidence} /></label>
            <label>Min market cap ($)<input type="number" name="minCap" min="0" step="any" defaultValue={filters.minCap} /></label>
            <label>Max market cap ($)<input type="number" name="maxCap" min="0" step="any" defaultValue={filters.maxCap} /></label>
          </div>
        </details>
        <div className="k-explorer-actions">
          <input type="search" name="q" aria-label="Token name or mint" placeholder="Token or mint address" defaultValue={filters.query} />
          <select name="sort" aria-label="Sort matches" defaultValue={filters.sort}>
            {SORT_OPTIONS.map(([id, label]) => <option value={id} key={id}>{label}</option>)}
          </select>
          <button type="submit">Apply filters</button>
          <Link href="/tokens/confidence">Reset</Link>
        </div>
      </form>

      {rows.length ? <div className="k-explorer-table" role="region" aria-label="Matched token observations" tabIndex={0}>
        <table>
          <thead><tr><th>Token</th><th>Matched confidence</th><th>Matched market cap</th><th>Observation (IST)</th><th>Latest confidence</th><th>Latest MC</th><th>Market</th></tr></thead>
          <tbody>{rows.map((row) => (
            <tr key={row.mint}>
              <th scope="row"><Link href={`/tokens/${row.mint}`}>{row.symbol ?? row.name ?? shortAddress(row.mint)}</Link><small>{shortAddress(row.mint)}</small></th>
              <td><ConfidenceBadge value={row.confidence} /></td>
              <td><strong>{compactUsd(row.mcap)}</strong></td>
              <td>{row.at ? fmtTime(row.at) : "Time unavailable"}<small className={row.source === "Latest available" ? "k-explorer-fallback" : ""}>{row.source}</small></td>
              <td><ConfidenceBadge value={row.latestConfidence} /></td>
              <td>{compactUsd(row.latestMcap)}</td>
              <td><a href={`https://gmgn.ai/sol/token/${encodeURIComponent(row.mint)}`} target="_blank" rel="noreferrer">GMGN</a></td>
            </tr>
          ))}</tbody>
        </table>
      </div> : <p className="k-explorer-empty">{total ? "No matches on this page." : "No observations match these filters."}</p>}
      {pages > 1 && <nav className="k-explorer-pages" aria-label="Confidence result pages">
        {filters.page > 1 && <Link href={pageHref(filters.page - 1)}>Previous</Link>}
        <span>Page {filters.page} of {pages}</span>
        {filters.page < pages && <Link href={pageHref(filters.page + 1)}>Next</Link>}
      </nav>}
    </main>
  );
}
