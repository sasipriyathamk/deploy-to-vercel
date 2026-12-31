import {isSolanaAddress} from "@/lib/logic/address";
import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { asDate } from "@/lib/db/rows";
import { istDateTime, short, usd } from "@/lib/ui/format";
import { Avatar } from "@/components/ui/avatar";
import { COLUMNS, NUMERIC_FIELDS, PAGE_SIZE, criteria, directory, type Params, type TokenRow } from "./data";

export const dynamic = "force-dynamic";
const percent = (v: number | null) => v == null ? "—" : `${v > 0 ? "+" : ""}${v.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
const fields = ["status", "confidence", "lock_conf", "price", "market_cap", "entry_mc", "gain", "peak", "drawdown", "liquidity", "volume", "holders", "latest_at"] as const;

function renderValue(t: TokenRow, k: typeof fields[number]) {
  if (k === "status") return <span className="chankeel-badge">{t.status}</span>;
  if (k === "price") return t.price == null ? "—" : `$${t.price.toPrecision(5)}`;
  if (k === "latest_at") return istDateTime(asDate(t.latest_at)?.getTime());
  if (k === "gain" || k === "peak" || k === "drawdown") return <span data-negative={(t[k] ?? 0) < 0} className="chankeel-percent">{percent(t[k])}</span>;
  if (k === "market_cap" || k === "entry_mc" || k === "liquidity" || k === "volume") return usd(t[k]);
  return t[k]?.toLocaleString("en-US") ?? "—";
}

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const filters = criteria(await searchParams);
  const data = await directory(await getDb(), filters);
  const last = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  const active = filters.statuses.length + filters.bounds.length;
  function href(page: number) {
    const p = new URLSearchParams();
    if (filters.search) p.set("q", filters.search);
    for (const status of filters.statuses) p.append("status", status);
    for (const { key, direction, value } of filters.bounds) p.set(`${key}_${direction}`, String(value));
    for (const [key, direction] of filters.sorts) p.append("sort", `${key}:${direction}`);
    p.set("page", String(page));
    return `/chankeel?${p}`;
  }

  return <>
    <header className="chankeel-title"><div><h1>Token directory</h1><p>Browse Keel’s latest stored market data and historical snapshots.</p></div><span className="chankeel-badge">{data.total.toLocaleString("en-US")} {data.total === 1 ? "match" : "matches"}</span></header>
    <form action="/chankeel" className="chankeel-panel">
      <div className="chankeel-search"><label><span>Find a token</span><input name="q" defaultValue={filters.search} placeholder="Name, symbol or mint address" type="search" maxLength={150} /></label><button>Apply</button><Link href="/chankeel">Reset</Link></div>
      <details open={active > 0 || undefined}>
        <summary>Filters{active ? ` (${active})` : ""}</summary>
        {data.statuses.length ? <fieldset className="chankeel-choices"><legend>Statuses</legend>{data.statuses.map((status) =>
          <label key={status}><input type="checkbox" name="status" value={status} defaultChecked={filters.statuses.includes(status)} /> {status}</label>)}</fieldset> : null}
        <div className="chankeel-ranges">{NUMERIC_FIELDS.map((key) => <fieldset key={key}><legend>{COLUMNS[key]}</legend>
          {(["min", "max"] as const).map((dir) => <label key={dir}>{dir === "min" ? "Min" : "Max"}<input name={`${key}_${dir}`} type="number" step="any" defaultValue={filters.bounds.find((b) => b.key === key && b.direction === dir)?.value} /></label>)}
        </fieldset>)}</div>
      </details>
      <details open={filters.sorts.length > 1 || undefined}><summary>Sort order</summary>
        <div className="chankeel-ranges">{[0, 1, 2, 3].map((index) => <label key={index}>Priority {index + 1}
          <select name="sort" defaultValue={filters.sorts[index]?.join(":") ?? ""}>
            <option value="">None</option>{Object.entries(COLUMNS).flatMap(([key, label]) => (["asc", "desc"] as const).map((direction) =>
              <option key={`${key}:${direction}`} value={`${key}:${direction}`}>{label} · {direction === "asc" ? "ascending" : "descending"}</option>))}
          </select></label>)}</div>
      </details>
    </form>

    {data.items.length ? <div className="chankeel-table-wrap" role="region" aria-label="Token results" tabIndex={0}><table className="chankeel-directory-table">
      <thead><tr><th scope="col">Token</th>{fields.map((key) => <th key={key} scope="col">{COLUMNS[key]}{key === "latest_at" ? " (IST)" : ""}</th>)}</tr></thead>
      <tbody>{data.items.map((token) => <tr key={token.mint}>
        <td><Link className="chankeel-token" href={isSolanaAddress(token.mint)?`/tokens/${encodeURIComponent(token.mint)}`:`/chankeel/${encodeURIComponent(token.mint)}`} prefetch={false}>
          <Avatar src={token.image_url} label={token.symbol ?? token.name ?? token.mint} size={34} />
          <span><strong>{token.name ?? token.symbol ?? short(token.mint)}</strong><small>{[token.symbol, short(token.mint)].filter(Boolean).join(" · ")}</small></span>
        </Link><Link className="chankeel-back" href={`/chankeel/${encodeURIComponent(token.mint)}`} prefetch={false}>Directory records</Link></td>
        {fields.map((key) => <td key={key}>{renderValue(token, key)}</td>)}
      </tr>)}</tbody>
    </table></div> : <p className="chankeel-panel">No tokens match these filters.</p>}
    <nav className="chankeel-pagination" aria-label="Token pages">
      <span>{data.total ? `${(data.page - 1) * PAGE_SIZE + 1}–${Math.min(data.page * PAGE_SIZE, data.total)} of ${data.total.toLocaleString("en-US")}` : "0 results"}</span>
      {data.page > 1 ? <Link href={href(data.page - 1)} prefetch={false}>Previous</Link> : null}
      <span>Page {data.page} of {last}</span>
      {data.page < last ? <Link href={href(data.page + 1)} prefetch={false}>Next</Link> : null}
    </nav>
  </>;
}
