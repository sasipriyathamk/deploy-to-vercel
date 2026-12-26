import { ArrowLeft, ArrowRight, ArrowUpRight, Search } from "lucide-react";
import Link from "next/link";
import { Shell } from "@/components/ui/shell";
import { FigureAvatar } from "@/components/ui/figure-avatar";
import { FigureWalletToggle } from "@/components/ui/figure-wallet-toggle";
import { getDb } from "@/lib/db/index";
import { FIGURE_FILTERS, searchFigures, type FigureFilter } from "@/lib/figures/store";
import { gmgnWallet } from "@/lib/ui/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Keel · Public Figures" };
const PAGE_SIZE = 30;
const FILTER_LABEL: Record<FigureFilter, string> = { all: "All", on: "Tracking on", off: "Tracking off" };

type Params = Record<string, string | string[] | undefined>;
const first = (value: Params[string]) => typeof value === "string" ? value : value?.[0];
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export default async function FiguresPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const q = first(params.q)?.trim().slice(0, 100) ?? "";
  const filter = FIGURE_FILTERS.find((key) => key === first(params.filter)) ?? "all";
  const requested = Math.max(1, Number.parseInt(first(params.page) ?? "", 10) || 1);
  const db = await getDb();
  let data = await searchFigures(db, { q, filter, limit: PAGE_SIZE, offset: (requested - 1) * PAGE_SIZE });
  const last = Math.max(1, Math.ceil(data.matching / PAGE_SIZE));
  const page = Math.min(requested, last);
  if (page !== requested) data = await searchFigures(db, { q, filter, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
  const { cards, matching, total } = data;

  const href = (opts: { page?: number; filter?: FigureFilter } = {}) => {
    const p = new URLSearchParams();
    const f = opts.filter ?? filter;
    if (q) p.set("q", q);
    if (f !== "all") p.set("filter", f);
    if (opts.page && opts.page > 1) p.set("page", String(opts.page));
    return p.size ? `/figures?${p}` : "/figures";
  };

  return (
    <Shell current="figures">
      <div className="pf-page">
        <header className="pf-head">
          <h1>Public Figures</h1>
          <p>{total.figures.toLocaleString("en-US")} figures · {total.wallets.toLocaleString("en-US")} wallets · {total.enabled.toLocaleString("en-US")} tracking on</p>
        </header>

        <form action="/figures" role="search" className="pf-search">
          {filter !== "all" ? <input type="hidden" name="filter" value={filter} /> : null}
          <label><Search size={18} aria-hidden />
            <input aria-label="Search by name, X handle or wallet" name="q" defaultValue={q} placeholder="Search name, @handle or wallet" maxLength={100} autoComplete="off" enterKeyHint="search" />
          </label>
          <button type="submit">Search</button>
        </form>
        <nav className="pf-filters" aria-label="Filter">
          {FIGURE_FILTERS.map((key) => <Link prefetch={false} key={key} href={href({ filter: key })} aria-current={filter === key ? "page" : undefined}>{FILTER_LABEL[key]}</Link>)}
          {q ? <Link prefetch={false} href={filter === "all" ? "/figures" : `/figures?filter=${filter}`} className="pf-clear">Clear</Link> : null}
        </nav>

        {cards.length === 0 ? <p className="pf-empty">{total.figures ? "No matching figures." : "No figures yet."}</p> : null}

        <ul className="pf-list">
          {cards.map((f) => {
            const compact = f.wallets.length > 3;
            const walletList = (
              <ul className="pf-wallets">
                {f.wallets.map((w) => (
                  <li key={w.address}>
                    <span className="pf-walletInfo">
                      <a href={gmgnWallet(w.address)} target="_blank" rel="noreferrer" title={w.address}>{short(w.address)}</a>
                      {w.label ? <small>{w.label}</small> : null}
                    </span>
                    <FigureWalletToggle address={w.address} enabled={w.enabled} conflicted={false} />
                  </li>
                ))}
              </ul>
            );
            return (
              <li key={f.slug} className="pf-card">
                <div className="pf-who">
                  <FigureAvatar src={f.image} name={f.name} tone={f.slug.charCodeAt(0) % 4} />
                  <div className="pf-name">
                    <strong>{f.name}</strong>
                    {f.handle ? <span>{f.handle}</span> : null}
                  </div>
                </div>
                <div className="pf-links">
                  {f.source === "deepnets" ? <a href={`https://deepnets.ai/figures/${f.slug}`} target="_blank" rel="noreferrer">Deepnets <ArrowUpRight size={13} /></a> : null}
                  {f.socials.map((s, i) => <a key={`${s.url}-${i}`} href={s.url} target="_blank" rel="noreferrer">{s.label} <ArrowUpRight size={13} /></a>)}
                </div>
                {f.wallets.length === 0 ? <p className="pf-none">No Solana wallet</p>
                  : compact ? <details><summary>{f.wallets.length} wallets</summary>{walletList}</details> : walletList}
              </li>
            );
          })}
        </ul>

        {last > 1 ? <nav className="pf-pager" aria-label="Pages">
          {page > 1 ? <Link prefetch={false} href={href({ page: page - 1 })}><ArrowLeft size={16} /> Prev</Link> : <span aria-disabled>Prev</span>}
          <span>{page} / {last} · {matching.toLocaleString("en-US")}</span>
          {page < last ? <Link prefetch={false} href={href({ page: page + 1 })}>Next <ArrowRight size={16} /></Link> : <span aria-disabled>Next</span>}
        </nav> : null}
      </div>
    </Shell>
  );
}
