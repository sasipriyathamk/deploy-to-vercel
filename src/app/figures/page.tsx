import Link from "next/link";
import { Shell } from "@/components/ui/shell";
import { FigureWalletToggle } from "@/components/ui/figure-wallet-toggle";
import { getDb } from "@/lib/db/index";
import { figureWalletLinks, loadFigures } from "@/lib/figures/store";
import { gmgnWallet, istDateTime } from "@/lib/ui/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Keel · Public Figures" };
const pageSize = 24;

export default async function FiguresPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { q, linked, page, figure } = await searchParams;
  const search = q?.trim().slice(0, 150) ?? "";
  const query = search.toLowerCase();
  const db = await getDb();
  const [figures, links] = await Promise.all([loadFigures(db), figureWalletLinks(db)]);
  const attributions = new Map<string, number>();
  const tracking = new Map(links.map((link) => {
    attributions.set(link.address, (attributions.get(link.address) ?? 0) + 1);
    return [link.address, link];
  }));
  const matching = figures.filter((f) => (!figure || f.slug === figure) && (linked !== "1" || f.wallets.length > 0)
    && (!query || [f.name, f.handle ?? "", ...f.wallets.map((wallet) => wallet.address)].some((value) => value.toLowerCase().includes(query))));
  const last = Math.max(1, Math.ceil(matching.length / pageSize));
  const current = Math.min(last, Math.max(1, Number.parseInt(page ?? "", 10) || 1));
  const pageHref = (n: number) => `/figures?${new URLSearchParams({ ...(search ? { q: search } : {}), ...(linked === "1" ? { linked } : {}), page: String(n) })}`;

  return (
    <Shell current="figures">
      <div className="page-h">
        <h1>Public Figures</h1>
        <p className="dim">{figures.length} profiles · {tracking.size} unique linked wallets. Wallet identities are attributed by Deepnets.</p>
      </div>
      <form action="/figures" className="toolbar figure-search">
        <label>Search <input name="q" defaultValue={search} placeholder="Name, handle or address" /></label>
        <label><input type="checkbox" name="linked" value="1" defaultChecked={linked === "1"} /> Linked wallets only</label>
        <button className="chip">Filter</button>
        {figure ? <Link href="/figures">All figures</Link> : null}
      </form>
      {matching.length === 0 ? <p className="card pad">{figures.length ? "No matching profiles." : "No Deepnets profiles have been imported yet."}</p> : null}
      <div className="figures-grid">
        {matching.slice((current - 1) * pageSize, current * pageSize).map((f) => (
          <article key={f.slug} className="card pad">
            <div className="sec-h"><h2>{f.name}</h2><span className="dim">{f.handle}</span></div>
            <div className="token-social-links">
              <a href={`https://deepnets.ai/figures/${f.slug}`} target="_blank" rel="noreferrer">Deepnets profile</a>
              {f.socials.map((social, index) => <a key={`${social.url}-${index}`} href={social.url} target="_blank" rel="noreferrer">{social.label}</a>)}
            </div>
            <p className="note">{f.observedAt ? `Checked ${istDateTime(f.observedAt)} IST` : ""}</p>
            {f.tokens.length > 0 ? <details><summary>Associated tokens ({f.tokens.length})</summary>
              <div className="token-social-links">{f.tokens.map((t, i) => <a key={`${t.url}-${i}`} href={t.url} target="_blank" rel="noreferrer">{t.label}</a>)}</div>
            </details> : null}
            {f.wallets.length ? (
              <ul className="figure-wallet-list">{f.wallets.map((wallet) => {
                const state = tracking.get(wallet.address);
                return <li key={wallet.address}>
                  <a className="mono" href={gmgnWallet(wallet.address)} target="_blank" rel="noreferrer">{wallet.address}</a>
                  {wallet.label ? <span className="dim">{wallet.label}</span> : null}
                  <FigureWalletToggle key={`${wallet.address}-${state?.enabled}-${state?.follow_enabled}`} address={wallet.address}
                    enabled={state?.enabled ?? false} followEnabled={state?.follow_enabled ?? false} conflicted={(attributions.get(wallet.address) ?? 0) > 1} />
                </li>;
              })}</ul>
            ) : <p className="dim">No linked wallets on Deepnets.</p>}
          </article>
        ))}
      </div>
      {last > 1 ? (
        <nav className="toolbar" aria-label="Figure pages">
          {current > 1 ? <Link className="chip" href={pageHref(current - 1)}>Previous</Link> : null}
          <span>Page {current} of {last}</span>
          {current < last ? <Link className="chip" href={pageHref(current + 1)}>Next</Link> : null}
        </nav>
      ) : null}
    </Shell>
  );
}
