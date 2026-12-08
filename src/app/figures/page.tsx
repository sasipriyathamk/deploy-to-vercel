import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronDown, Search, Users, Wallet, Radio } from "lucide-react";
import Link from "next/link";
import { Shell } from "@/components/ui/shell";
import { FigureWalletToggle } from "@/components/ui/figure-wallet-toggle";
import { getDb } from "@/lib/db/index";
import { figureWalletLinks, loadFigures } from "@/lib/figures/store";
import { gmgnWallet, istDateTime } from "@/lib/ui/format";
import styles from "./directory.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Keel · Public Figures" };
const PAGE_SIZE = 24;
const FILTERS = [
  { key: "all", label: "All figures" },
  { key: "linked", label: "Linked wallets" },
  { key: "tracked", label: "Tracking on" },
] as const;

type Filter = typeof FILTERS[number]["key"];
type Params = Record<string, string | string[] | undefined>;
const first = (value: Params[string]) => typeof value === "string" ? value : value?.[0];

export default async function FiguresPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const search = first(params.q)?.trim().slice(0, 150) ?? "";
  const query = search.toLowerCase();
  const figure = first(params.figure);
  const filter = FILTERS.find(({ key }) => key === first(params.filter))?.key ?? (first(params.linked) === "1" ? "linked" : "all");
  const db = await getDb();
  const [figures, links] = await Promise.all([loadFigures(db), figureWalletLinks(db)]);
  const attributions = new Map<string, number>();
  const tracking = new Map(links.map((link) => {
    attributions.set(link.address, (attributions.get(link.address) ?? 0) + 1);
    return [link.address, link];
  }));
  const active = new Set([...tracking.values()].filter((wallet) => wallet.enabled || wallet.follow_enabled).map((wallet) => wallet.address));
  const matching = figures.filter((f) => (!figure || f.slug === figure)
    && (filter !== "linked" || f.wallets.length > 0)
    && (filter !== "tracked" || f.wallets.some((wallet) => active.has(wallet.address)))
    && (!query || [f.name, f.handle ?? "", ...f.wallets.map((wallet) => wallet.address)].some((value) => value.toLowerCase().includes(query))));
  const last = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const current = Math.min(last, Math.max(1, Number.parseInt(first(params.page) ?? "", 10) || 1));
  const offset = (current - 1) * PAGE_SIZE;

  function href(options: { page?: number; filter?: Filter; figure?: string } = {}) {
    const selectedFilter = options.filter ?? filter;
    const p = new URLSearchParams();
    if (!options.figure && search) p.set("q", search);
    if (!options.figure && selectedFilter !== "all") p.set("filter", selectedFilter);
    if (options.page && options.page > 1) p.set("page", String(options.page));
    if (options.figure) p.set("figure", options.figure);
    return p.size ? `/figures?${p}` : "/figures";
  }

  return (
    <Shell current="figures">
      <div className={styles.directory}>
        <header className={styles.hero}>
          <div className={styles.intro}>
            {figure ? <Link className={styles.back} href="/figures"><ArrowLeft size={16} /> Public Figures</Link> : null}
            <h1>{figure && matching[0] ? matching[0].name : "Public Figures"}</h1>
            <p>Explore Solana wallets attributed by Deepnets and manage Keel tracking.</p>
          </div>
          {!figure ? <dl className={styles.stats}>
            <div><dt><Users size={16} /> Profiles</dt><dd>{figures.length.toLocaleString("en-US")}</dd></div>
            <div><dt><Wallet size={16} /> Linked wallets</dt><dd>{tracking.size.toLocaleString("en-US")}</dd></div>
            <div><dt><Radio size={16} /> Tracking on</dt><dd>{active.size.toLocaleString("en-US")}</dd></div>
          </dl> : null}
        </header>

        {!figure ? <section aria-label="Filter figures" className={styles.controls}>
          <form action="/figures" role="search" className={styles.search}>
            {filter !== "all" ? <input type="hidden" name="filter" value={filter} /> : null}
            <label className={styles.searchBox}><Search size={19} aria-hidden />
              <input aria-label="Search by name, handle or wallet" name="q" defaultValue={search} placeholder="Search name, handle or wallet" maxLength={150} />
            </label>
            <button type="submit">Search</button>
          </form>
          <nav className={styles.filters} aria-label="Wallet filters">
            {FILTERS.map(({ key, label }) => <Link key={key} href={href({ filter: key })} aria-current={filter === key ? "page" : undefined}>{label}</Link>)}
          </nav>
        </section> : null}

        {!figure && matching.length ? <div className={styles.results}>
          <span>{offset + 1}–{Math.min(offset + PAGE_SIZE, matching.length)} of {matching.length} figures</span>
          {search ? <Link href={filter === "all" ? "/figures" : `/figures?filter=${filter}`}>Clear search</Link> : null}
        </div> : null}

        {matching.length === 0 ? <section className={styles.empty}>
          <Users size={26} aria-hidden />
          <h2>{!figures.length ? "No profiles imported yet" : figure ? "Figure not found" : "No matching figures"}</h2>
          {figures.length ? <Link href="/figures">Browse all figures <ArrowRight size={16} /></Link> : null}
        </section> : null}

        <div className={figure ? styles.single : styles.grid}>
          {matching.slice(offset, offset + PAGE_SIZE).map((f) => {
            const enabledCount = f.wallets.filter((w) => active.has(w.address)).length;
            return (
              <article key={f.slug} className={styles.card}>
                <header className={styles.identity}>
                  <span className={styles.avatar} data-color={f.slug.charCodeAt(0) % 3} aria-hidden>{[...f.name][0]?.toUpperCase()}</span>
                  <div className={styles.name}>
                    {figure ? null : <h2><Link href={href({ figure: f.slug })} prefetch={false}>{f.name}</Link></h2>}
                    {f.handle ? <span>{f.handle}</span> : null}
                  </div>
                  {enabledCount ? <span className={styles.active}>{enabledCount} tracking</span> : null}
                </header>

                <div className={styles.sources}>
                  <a href={`https://deepnets.ai/figures/${f.slug}`} target="_blank" rel="noreferrer">Deepnets <ArrowUpRight size={15} /></a>
                  {f.socials.map((social, i) => <a key={`${social.url}-${i}`} href={social.url} target="_blank" rel="noreferrer">{social.label} <ArrowUpRight size={15} /></a>)}
                </div>

                <div className={styles.details}>
                  {f.wallets.length ? <details open={figure ? true : undefined}>
                    <summary><Wallet size={17} /> {f.wallets.length} linked {f.wallets.length === 1 ? "wallet" : "wallets"} <ChevronDown size={16} /></summary>
                    <ul className={styles.wallets}>{f.wallets.map((wallet) => {
                      const state = tracking.get(wallet.address);
                      return <li key={wallet.address}>
                        <a className={styles.address} href={gmgnWallet(wallet.address)} target="_blank" rel="noreferrer">{wallet.address}</a>
                        {wallet.label && wallet.label !== "Attributed by Deepnets" ? <span className="dim">{wallet.label}</span> : null}
                        <FigureWalletToggle key={`${wallet.address}-${state?.enabled}-${state?.follow_enabled}`} address={wallet.address}
                          enabled={state?.enabled ?? false} followEnabled={state?.follow_enabled ?? false} conflicted={(attributions.get(wallet.address) ?? 0) > 1} />
                      </li>;
                    })}</ul>
                  </details> : <span className={styles.noWallets}><Wallet size={17} /> No linked wallets</span>}

                  {f.tokens.length ? <details>
                    <summary>Associated tokens ({f.tokens.length}) <ChevronDown size={16} /></summary>
                    <div className={styles.sources}>{f.tokens.map((t, i) => <a key={`${t.url}-${i}`} href={t.url} target="_blank" rel="noreferrer">{t.label} <ArrowUpRight size={15} /></a>)}</div>
                  </details> : null}
                </div>
                {f.observedAt ? <footer className={styles.checked}>Checked {istDateTime(f.observedAt)} IST</footer> : null}
              </article>
            );
          })}
        </div>

        {last > 1 ? <nav className={styles.pagination} aria-label="Figure pages">
          {current > 1 ? <Link href={href({ page: current - 1 })}><ArrowLeft size={16} /> Previous</Link> : <span aria-disabled>Previous</span>}
          <span>Page {current} of {last}</span>
          {current < last ? <Link href={href({ page: current + 1 })}>Next <ArrowRight size={16} /></Link> : <span aria-disabled>Next</span>}
        </nav> : null}
      </div>
    </Shell>
  );
}
