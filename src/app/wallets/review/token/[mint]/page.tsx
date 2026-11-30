import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/db/index";
import { asDate, asNumber } from "@/lib/db/rows";
import { HISTORY_PAGE, tokenDossier } from "@/lib/wallets/token-view";
import { NotesPanel } from "@/components/notes/notes-panel";
import { SocialBadges } from "@/components/socials/badges";
import "../../../../intel/intel.css";
import "../../../../keelo/keelo.css";
import "../../review.css";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Token review" };

const n = (v: unknown) => asNumber(v);
const mc = (v: unknown) => { const x = n(v); return x == null ? "—" : x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}K` : `$${x.toFixed(0)}`; };
const px = (v: unknown) => { const x = n(v); return x == null ? "—" : `$${x < 0.001 ? x.toExponential(3) : x.toPrecision(4)}`; };
const int = (v: unknown) => { const x = n(v); return x == null ? "—" : Math.round(x).toLocaleString("en-US"); };
const pc = (v: unknown, frac = false) => { const x = n(v); return x == null ? "—" : `${(frac ? x * 100 : x).toFixed(frac ? 1 : 1)}%`; };
const xx = (v: number | null) => (v == null ? "—" : `${v.toFixed(2)}x`);
const ist = (v: unknown) => { const d = typeof v === "number" ? new Date(v) : asDate(v); return d ? d.toLocaleString("en-IN", { timeZone: "Asia/Calcutta", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) + " IST" : "—"; };
const ago = (t: number | null) => { if (t == null) return "—"; const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${(s / 3600).toFixed(1)}h ago`; };
const PATH = { lock: "Keel Intel (lock path)", intel: "Keel Intel (2+ wallets)", multi: "Multi Intel (not in Intel)", keel: "Keel only" } as const;

function KV({ rows }: { rows: [string, React.ReactNode][] }) {
  return <div className="ko-scroll"><table className="ko-t"><tbody>{rows.map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}</tbody></table></div>;
}

export default async function TokenReview({ params, searchParams }: { params: Promise<{ mint: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ mint }, sp] = await Promise.all([params, searchParams]);
  if (!mint || mint.length < 32) notFound();
  const page = Math.max(0, Number(sp.page) || 0);
  const d = await tokenDossier(await getDb(), mint, page);
  if (!d) notFound();
  const t = d.tok;
  const o = d.outcome;
  const s = (d.intel?.snapshot ?? {}) as Record<string, unknown>;
  const g = d.gmgn ?? {};
  const reasons = Array.isArray(t.confidence_reasons) ? (t.confidence_reasons as string[]) : [];
  const back = sp.from ? `/wallets/review?${new URLSearchParams({ wallet: sp.from, w: sp.w ?? "7d" })}` : "/wallets/review";
  const pages = Math.ceil(d.historyTotal / HISTORY_PAGE);
  const k = d.keelo;
  const kPnl = k ? (n(k.proceeds_usd) ?? 0) + (k.status === "open" ? (n(k.qty_open) ?? 0) * (n(k.last_price_usd) ?? 0) : 0) - (n(k.cost_usd) ?? 0) : null;

  return (
    <main className="ki-root">
      <div className="ki-wrap">
        <header className="ki-head">
          <div>
            <h1>${String(t.symbol ?? mint.slice(0, 5))}</h1>
            <p>{String(t.name ?? "")} · <span className="wr-addr">{mint}</span> <SocialBadges paid={d.socials?.dexPaid} cto={d.socials?.cto} twitterUrl={d.socials?.twitterUrl} /></p>
          </div>
          <nav className="ki-nav"><Link href={back}>← Wallet review</Link><a href={`/tokens/${mint}`}>Keel token page</a><a href={`https://dexscreener.com/solana/${mint}`} target="_blank" rel="noreferrer">Dex</a><a href={`https://gmgn.ai/sol/token/${mint}`} target="_blank" rel="noreferrer">GMGN</a></nav>
        </header>

        <section className="ki-stats">
          <div className="ki-hero">
            <div className="ki-hero-main"><label>Now MC</label><b>{mc(d.live?.mcap ?? t.last_mcap_usd)}</b>
              <small>{d.live ? `Live from ${d.live.source}, observed ${ago(d.live.at)} (${ist(d.live.at)})` : `Live fetch failed; stored ${String(t.market_source ?? "")} value from ${ist(t.price_at)}`}</small></div>
            <div><label>Price</label><b>{px(d.live?.price ?? t.last_price_usd)}</b></div>
            <div><label>Liquidity</label><b>{mc(d.live?.liq ?? t.last_liq_usd)}</b></div>
            <div><label>Vol 1h</label><b>{mc(d.live?.volH1 ?? t.last_vol_h1)}</b></div>
            <div><label>Buys / sells 1h</label><b>{int(d.live?.buysH1 ?? t.last_buys_h1)} / {int(d.live?.sellsH1 ?? t.last_sells_h1)}</b></div>
            <div><label>1h change</label><b>{pc(d.live?.chgH1 ?? t.last_price_change_h1)}</b></div>
            <div><label>Ref MC</label><b>{mc(o.refMcap)}</b><small style={{ display: "block", color: "var(--mut)" }}>{o.refKind === "intel" ? "Intel entry" : "first seen"}</small></div>
            <div><label>Peak</label><b className={o.peakX != null && o.peakX >= 2 ? "up" : ""}>{xx(o.peakX)}</b></div>
            <div><label>Now</label><b className={o.nowX != null && o.nowX < 1 ? "dn" : "up"}>{xx(o.nowX)}</b>{o.rug ? <small className="dn" style={{ display: "block" }}>rugged</small> : null}</div>
          </div>
        </section>

        <NotesPanel type="token" target={mint} />


        <section className="ko-sec"><h2>CTO, Dex paid and socials {d.socials?.fetchedAt ? `(${ist(d.socials.fetchedAt)}, ${ago(d.socials.fetchedAt)})` : ""}</h2>
          {d.socials ? <div>
            <KV rows={[
              ["Dex paid", d.socials.dexPaid ? "Yes — a profile, ad, boost or community takeover was paid for" : "No paid DexScreener order found"],
              ["Community takeover", d.socials.cto ? `Yes${d.socials.ctoAtIst ? ` · ${d.socials.ctoAtIst}` : ""}` : "No"],
              ["X / Twitter", d.socials.twitterUrl ? <a href={d.socials.twitterUrl} target="_blank" rel="noreferrer">@{d.socials.twitterHandle ?? "link"}</a> : "—"],
              ["Telegram", d.socials.telegram ? <a href={d.socials.telegram} target="_blank" rel="noreferrer">{d.socials.telegram}</a> : "—"],
              ["Website", d.socials.website ? <a href={d.socials.website} target="_blank" rel="noreferrer">{d.socials.website}</a> : "—"],
              ["Source of each", d.socials.sources && Object.keys(d.socials.sources).length ? Object.entries(d.socials.sources).map(([k, v]) => `${k}: ${v}`).join(" · ") : "—"],
              ["Paying wallet", "Not published on DexScreener's free APIs. Orders have a payment time but no transaction or wallet, and are often paid by card off-chain."],
              ["X profile stats", "The handle is stored here. Follower counts and account age are not in the app (that would need the paid X API)."],
            ]} />
            {d.socials.orders.length || d.socials.boosts.length ? (
              <div className="ko-scroll" style={{ marginTop: 12 }}>
                <table className="ko-t"><thead><tr><th>Kind</th><th>Type / id</th><th>Status / amount</th><th>Paid (IST)</th></tr></thead>
                  <tbody>
                    {d.socials.orders.map((o, i) => <tr key={`o${i}`}><td>Order</td><td>{o.type}</td><td>{o.status ?? "—"}</td><td>{o.paidAtIst ?? "—"}</td></tr>)}
                    {d.socials.boosts.map((b, i) => <tr key={`b${i}`}><td>Boost</td><td>{b.id ?? "—"}</td><td>{b.amount == null ? "—" : b.amount}</td><td>{b.paidAtIst ?? "—"}</td></tr>)}
                  </tbody></table>
              </div>
            ) : <div className="ko-scroll"><div className="ko-empty">No Dex orders stored yet.</div></div>}
          </div> : <div className="ko-scroll"><div className="ko-empty">No CTO or socials fetched yet. They refresh for Intel, locks, Keelo and conf 60+ tokens about every hour.</div></div>}
        </section>

        <section className="ko-sec"><h2>Status</h2>
          <KV rows={[
            ["How it entered", PATH[o.path]],
            ["Keel conf now", `${t.confidence == null ? "—" : Math.round(n(t.confidence)!)}${reasons.length ? ` · ${reasons.join(" · ")}` : ""}`],
            ["Keel status", `${String(t.status ?? "—")}${t.archive_reason ? ` (${String(t.archive_reason)})` : ""} · venue ${String(t.venue ?? "—")}${t.graduated === false ? " · not graduated" : ""}`],
            ["First seen", `${ist(t.first_seen_at)} at ${mc(t.first_seen_mcap_usd)}`],
            ["Token created", ist(t.pair_created_at)],
            ["ATH since first seen", `${mc(t.ath_mcap_usd)} at ${ist(t.ath_at)}`],
            ["Keel Intel", d.intel ? `${ist(d.intel.entry_at)} · entry MC ${mc(d.intel.entry_mcap_usd)} · ${String(d.intel.entry_source)} · ${int(d.intel.entry_count)} wallets${d.intel.approx ? ` · approx (${String(d.intel.approx_note ?? "")})` : ""}` : "not in Intel"],
            ["Lock (conf 80+)", d.lock ? `${ist(d.lock.locked_at)} · conf ${int(d.lock.entry_confidence)} · MC ${mc(d.lock.entry_mcap_usd)} · peak ${mc(d.lock.peak_mcap_usd)}${d.lock.relock ? " · relock" : ""}` : "no lock"],
            ["Multi Intel", d.multi ? `${int(d.multi.wallet_count)} wallets` : "—"],
          ]} />
        </section>

        <section className="ko-sec"><h2>Tracked wallets that bought it ({d.buys.length})</h2>
          <div className="ko-scroll"><table className="ko-t"><thead><tr><th>Wallet</th><th>First buy (IST)</th><th>Buys</th><th>SOL</th></tr></thead>
            <tbody>{d.buys.map((b) => <tr key={String(b.wallet)}><td><Link href={`/wallets/review?${new URLSearchParams({ wallet: String(b.wallet), w: sp.w ?? "7d" })}`}><b>{String(b.label)}</b></Link>{b.wallet === t.sniper_wallet ? <span className="ko-tag">first</span> : null}{b.enabled === false ? <span className="ko-tag">off</span> : null}</td><td>{ist(b.at)}</td><td>{int(b.n)}</td><td>{n(b.sol)?.toFixed(3) ?? "—"}</td></tr>)}</tbody></table>
            {d.buys.length === 0 ? <div className="ko-empty">No tracked-wallet buys stored.</div> : null}</div>
        </section>

        <section className="ko-sec"><h2>Keelo</h2>
          {k ? (
            <div className="ko-scroll"><table className="ko-t"><thead><tr><th>Time</th><th>Side</th><th>USD</th><th>MC</th><th>x</th><th>Why</th></tr></thead>
              <tbody>{d.trades.map((tr, i) => <tr key={i}><td>{ist(tr.at)}</td><td>{String(tr.side)} · {String(tr.kind)}</td><td>${n(tr.usd)?.toFixed(2)}</td><td>{mc(tr.mcap_usd)}</td><td>{xx(n(tr.x))}</td><td className="wrap">{String(tr.reason ?? "")}</td></tr>)}</tbody></table>
              <div className="ko-empty">Position {String(k.status)}{k.close_reason ? ` (${String(k.close_reason)})` : ""} · P&amp;L <b className={kPnl! >= 0 ? "up" : "dn"}>{kPnl! >= 0 ? "+" : "-"}${Math.abs(kPnl!).toFixed(2)}</b></div></div>
          ) : <div className="ko-scroll"><div className="ko-empty">Keelo did not trade this token.</div></div>}
        </section>

        <section className="ko-sec"><h2>Snapshot at Keel Intel entry</h2>
          {d.intel ? <KV rows={[
            ["Sampled", `${ist(s.sampledAt)} (${String(s.src ?? "")})`],
            ["Conf / safety / momentum / flow", `${int(s.conf)} / ${int(s.safety)} / ${int(s.momentum)} / ${int(s.flow)}`],
            ["MC / price / liq", `${mc(s.mcap)} / ${px(s.price)} / ${mc(s.liq)}`],
            ["1h: buys / sells / vol / change", `${int(s.buys1h)} / ${int(s.sells1h)} / ${mc(s.vol1h)} / ${pc(s.chg1h)}`],
            ["Smart / KOL / holders", `${int(s.smart)} / ${int(s.kol)} / ${int(s.holders)}`],
          ]} /> : <div className="ko-scroll"><div className="ko-empty">Not in Keel Intel.</div></div>}
        </section>

        <section className="ko-sec"><h2>Latest GMGN data {d.gmgnAt ? `(${ist(d.gmgnAt)}, ${ago(d.gmgnAt)})` : ""}</h2>
          {d.gmgn ? <KV rows={[
            ["Safety / momentum / flow", `${int(g.safety)} / ${int(g.momentum)} / ${int(g.flow)}`],
            ["Smart / KOL / snipers / holders", `${int(g.smartDegen)} / ${int(g.renowned)} / ${int(g.sniperCount)} / ${int(g.holderCount)}`],
            ["Top 10 / bundler / insider / dev hold", `${pc(g.top10Rate, true)} / ${pc(g.bundlerRate, true)} / ${pc(g.insiderRate, true)} / ${pc(g.devHoldRate, true)}`],
            ["Rug ratio / honeypot / renounced (mint, freeze)", `${pc(g.rugRatio, true)} / ${String(g.honeypot ?? "—")} / ${String(g.mintRenounced ?? "—")}, ${String(g.freezeRenounced ?? "—")}`],
            ["1h: buys / sells / vol / change, 5m change", `${int(g.buys1h)} / ${int(g.sells1h)} / ${mc(g.volume1h)} / ${pc(g.change1h)}, ${pc(g.change5m)}`],
          ]} /> : <div className="ko-scroll"><div className="ko-empty">GMGN has not fetched this token yet.</div></div>}
        </section>

        <section className="ko-sec"><h2>Score timeline ({d.historyTotal} snapshots, newest first)</h2>
          <div className="ko-scroll"><table className="ko-t"><thead><tr><th>Time (IST)</th><th>Conf</th><th>Safety</th><th>Mom</th><th>Flow</th><th>MC</th><th>Liq</th><th>Holders</th><th>Top10</th><th>Smart</th><th>KOL</th><th>5m</th><th>1h</th><th>Buy pres.</th><th>Bundler</th><th>Insider</th><th>Rug</th><th>Src</th></tr></thead>
            <tbody>{d.history.map((h, i) => <tr key={i}><td>{ist(h.observed_at)}</td><td>{int(h.confidence)}</td><td>{int(h.safety)}</td><td>{int(h.momentum)}</td><td>{int(h.flow)}</td><td>{mc(h.mcap_usd)}</td><td>{mc(h.liq_usd)}</td><td>{int(h.holder_count)}</td><td>{pc(h.top10_rate, true)}</td><td>{int(h.smart_degen_count)}</td><td>{int(h.renowned_count)}</td><td>{pc(h.change_5m)}</td><td>{pc(h.change_1h)}</td><td>{pc(h.buy_pressure, true)}</td><td>{pc(h.bundler_rate, true)}</td><td>{pc(h.insider_rate, true)}</td><td>{pc(h.rug_ratio, true)}</td><td>{String(h.source ?? "")}</td></tr>)}</tbody></table>
            {d.history.length === 0 ? <div className="ko-empty">No stored score snapshots.</div> : null}</div>
          {pages > 1 ? <p className="wr-pages">{page > 0 ? <Link href={`?${new URLSearchParams({ ...(sp.from ? { from: sp.from } : {}), w: sp.w ?? "7d", page: String(page - 1) })}`}>← Newer</Link> : null} Page {page + 1} of {pages} {page + 1 < pages ? <Link href={`?${new URLSearchParams({ ...(sp.from ? { from: sp.from } : {}), w: sp.w ?? "7d", page: String(page + 1) })}`}>Older →</Link> : null}</p> : null}
        </section>
      </div>
    </main>
  );
}
