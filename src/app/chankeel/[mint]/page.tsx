import {isSolanaAddress} from "@/lib/logic/address";
import { CodexLink } from "@/components/ui/codex-link";
import { loadProAlert } from "@/lib/pro-alerts/store";
import { ProAlertCard } from "@/components/ui/pro-alert-card";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Avatar } from "@/components/ui/avatar";
import { getDb } from "@/lib/db/index";
import { asDate } from "@/lib/db/rows";
import { gmgnToken, deepnetsToken, istDateTime, usd } from "@/lib/ui/format";
import { secline, tidy } from "./records";
import { first, pageOf, SECTIONS, tokenSection, tokenSummary, type Params, type Section } from "../data";

export const dynamic = "force-dynamic";

function Fields({ row }: { row: Record<string, unknown> }) {
  return <dl className="chankeel-fields">{Object.entries(row).map(([key, value]) => <div key={key}>
    <dt>{tidy(key)}</dt><dd>{typeof value === "object" && value !== null ? <details><summary>View data</summary><pre>{JSON.stringify(value, null, 2)}</pre></details>
      : value == null ? "—" : typeof value === "boolean" ? value ? "Yes" : "No" : String(value)}</dd>
  </div>)}</dl>;
}

export default async function Page({ params, searchParams }: { params: Promise<{ mint: string }>; searchParams: Promise<Params> }) {
  const [{ mint }, query] = await Promise.all([params, searchParams]);
  if (!mint || mint.length > 100) notFound();
  const value = first(query.section);
  const section = value === "overview" ? null : value && Object.hasOwn(SECTIONS, value) ? value as Section : "captures";
  const page = pageOf(query.page);
  const db = await getDb();
  const [{ token, summary }, records, proAlert] = await Promise.all([tokenSummary(db, mint), section ? tokenSection(db, mint, section, page) : null, loadProAlert(db, mint)]);
  if (!token || !summary) notFound();
  const name = summary.name ?? summary.symbol ?? mint;
  const href = (s: Section | "overview", n = 1) => `/chankeel/${encodeURIComponent(mint)}?section=${s}&page=${n}`;

  return <>
    <Link className="chankeel-back" href="/chankeel">← All tokens</Link>
    <header className="chankeel-title"><div className="chankeel-token"><Avatar src={summary.image_url} label={name} size={54} />
      <div><h1>{name}</h1><p className="chankeel-address">{mint}</p></div></div>
      <div className="chankeel-links">{isSolanaAddress(mint)&&<Link href={`/tokens/${encodeURIComponent(mint)}`} prefetch={false}>Unified token detail ↗</Link>}<Link href={`/chankeel/tools?mint=${encodeURIComponent(mint)}`}>MadeOnSol tools</Link><CodexLink mint={mint}/><a href={gmgnToken(encodeURIComponent(mint))} target="_blank" rel="noreferrer">GMGN ↗</a><a href={deepnetsToken(encodeURIComponent(mint))} target="_blank" rel="noreferrer">Deepnets ↗</a></div>
    </header>
    <div className="chankeel-metrics">
      {[["Market cap", usd(summary.market_cap)], ["Entry MC", usd(summary.entry_mc)], ["Liquidity", usd(summary.liquidity)],
        ["Confidence", summary.confidence ?? "—"], ["Status", summary.status], ["Updated (IST)", istDateTime(asDate(summary.latest_at)?.getTime())]].map(([label, val]) =>
          <div key={label}><span>{label}</span><strong>{val}</strong></div>)}
    </div>
    {proAlert ? <ProAlertCard alert={proAlert} /> : null}
    <nav className="chankeel-tabs" aria-label="Token data">
      <Link href={href("overview")} aria-current={!section ? "page" : undefined} prefetch={false}>Token record</Link>
      {(Object.entries(SECTIONS) as [Section, { label: string }][]).map(([key, config]) =>
        <Link key={key} href={href(key)} aria-current={section === key ? "page" : undefined} prefetch={false}>{config.label}</Link>)}
    </nav>
    {!section ? <section className="chankeel-panel"><h2>Stored token record</h2><Fields row={token} /></section> : <>
      <h2>{SECTIONS[section].label}</h2>
      {!records?.rows.length ? <p className="chankeel-panel">No records on this page.</p> : null}
      {records?.rows.map((row, index) => <details className="chankeel-panel" key={index} open={index === 0 || undefined}>
        <summary>{secline(row, index + 1)}</summary><Fields row={row} />
      </details>)}
      {page > 1 || records?.more ? <nav className="chankeel-pagination" aria-label="Snapshot pages">
        {page > 1 ? <Link href={href(section, page - 1)} prefetch={false}>Previous</Link> : null}
        <span>Page {page}</span>{records?.more ? <Link href={href(section, page + 1)} prefetch={false}>Next</Link> : null}
      </nav> : null}
    </>}
  </>;
}
