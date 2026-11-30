import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { WINDOWS, walletReview, walletTokens, windowOf, type PulledToken, type WalletSummary } from "@/lib/wallets/review";
import { WalletToggle } from "./toggle";
import "../../intel/intel.css";
import "../../keelo/keelo.css";
import "./review.css";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Wallet review" };
export const viewport = { themeColor: "#07090d", width: "device-width", initialScale: 1, viewportFit: "cover" } as const;

const xx = (v: number | null) => (v == null ? "—" : `${v.toFixed(2)}x`);
const mc = (v: number | null) => (v == null ? "—" : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : `$${(v / 1e3).toFixed(1)}K`);
const ist = (t: number | null) => (t ? new Date(t).toLocaleString("en-IN", { timeZone: "Asia/Calcutta", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) + " IST" : "—");
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");
const PATH: Record<PulledToken["path"], string> = { lock: "Intel (lock)", intel: "Intel (wallets)", multi: "Multi Intel", keel: "Keel only" };
type Sort = "rug" | "2x" | "tokens" | "intel";
const SORTS: Sort[] = ["rug", "2x", "tokens", "intel"];

function q(win: string, sort: string, wallet?: string, page?: number) {
  const p = new URLSearchParams({ w: win, s: sort });
  if (wallet) p.set("wallet", wallet);
  if (page) p.set("page", String(page));
  return `/wallets/review?${p}`;
}

function sortBy(ws: WalletSummary[], s: Sort) {
  const key = (w: WalletSummary) => (s === "rug" ? w.rugged : s === "2x" ? w.hit2x : s === "intel" ? w.intel : w.tokens);
  return [...ws].sort((a, b) => key(b) - key(a) || b.tokens - a.tokens);
}

export default async function WalletReviewPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const win = windowOf(sp.w);
  const sort: Sort = SORTS.includes(sp.s as Sort) ? (sp.s as Sort) : "rug";
  const db = await getDb();
  const review = await walletReview(db, win);
  const sel = sp.wallet ? review.wallets.find((w) => w.address === sp.wallet) ?? null : null;
  const page = Math.max(0, Number(sp.page) || 0);
  const detail = sel ? await walletTokens(db, sel.address, win, page) : null;
  const ws = sortBy(review.wallets, sort);

  return (
    <main className="ki-root">
      <div className="ki-wrap">
        <header className="ki-head">
          <div>
            <h1>Wallet review</h1>
            <p>Tokens each tracked wallet pulled into Keel, and how they did. Data only: nothing is flagged or removed automatically. Selling or holding is never counted.</p>
          </div>
          <nav className="ki-nav"><Link href="/wallets">Wallets</Link><Link href="/intel">Keel Intel</Link><Link href="/keelo">Keelo</Link></nav>
        </header>
        <div className="ki-controls" style={{ marginBottom: 12 }}>
          <div className="ki-seg">{WINDOWS.map((w) => <Link key={w} href={q(w, sort, sel?.address)} className={w === win ? "on" : ""}>{w === "all" ? "All" : w}</Link>)}</div>
          <div className="ki-seg">{SORTS.map((s) => <Link key={s} href={q(win, s, sel?.address)} className={s === sort ? "on" : ""}>{s === "rug" ? "Most rugs" : s === "2x" ? "Most 2x" : s === "intel" ? "Most Intel" : "Most tokens"}</Link>)}</div>
        </div>

        {sel && detail ? (
          <section className="ko-sec">
            <div className="wr-head">
              <div>
                <h2 style={{ marginBottom: 4 }}>{sel.label} <span className="ko-tag">{sel.enabled ? "On" : "Off"}</span></h2>
                <a className="wr-addr" href={`https://gmgn.ai/sol/address/${sel.address}`} target="_blank" rel="noreferrer">{sel.address}</a>
              </div>
              <div className="wr-actions"><WalletToggle address={sel.address} label={sel.label} enabled={sel.enabled} /><Link className="wr-btn" href={q(win, sort)}>Close</Link></div>
            </div>
            <p className="wr-sum">{sel.tokens} tokens ({sel.first} first in) · {sel.intel} Intel · {sel.locks} locks · {sel.hit2x} hit 2x · {sel.hit5x} hit 5x · <b className="dn">{sel.rugged} rugged ({pct(sel.rugged, sel.scored)})</b> · median peak {xx(sel.medPeakX)} · median now {xx(sel.medNowX)}{sel.keeloTrades ? ` · Keelo ${sel.keeloPnl >= 0 ? "+" : "-"}$${Math.abs(sel.keeloPnl).toFixed(2)} on ${sel.keeloTrades}` : ""}</p>
            <div className="ko-scroll">
              <table className="ko-t"><thead><tr><th>Token</th><th>Bought (IST)</th><th>How it entered</th><th>Conf</th><th>Ref MC</th><th>Peak</th><th>Now</th><th>Rug</th><th>Keelo</th></tr></thead>
                <tbody>{detail.tokens.map((t) => (
                  <tr key={t.mint} className={t.rug ? "wr-rug" : ""}>
                    <td><Link href={`/wallets/review/token/${t.mint}?${new URLSearchParams({ from: sel.address, w: win })}`}>${t.symbol}</Link>{t.first ? <span className="ko-tag">first</span> : null}</td>
                    <td>{ist(t.boughtAt)}</td>
                    <td>{PATH[t.path]}{t.logOnly ? " · log only" : ""}{t.multi >= 2 ? ` · x${t.multi}` : ""}</td>
                    <td>{t.conf == null ? "—" : Math.round(t.conf)}</td>
                    <td>{mc(t.refMcap)}<small className="wr-dim"> {t.refKind === "intel" ? "intel" : t.refKind === "first_seen" ? "first seen" : t.refKind ?? ""}</small></td>
                    <td className={t.peakX != null && t.peakX >= 2 ? "up" : ""}>{xx(t.peakX)}</td>
                    <td className={t.nowX != null && t.nowX < 1 ? "dn" : "up"}>{xx(t.nowX)}</td>
                    <td>{t.rug ? <b className="dn">rug</b> : ""}</td>
                    <td>{t.keelo ? <span className={t.keelo.pnl >= 0 ? "up" : "dn"}>{t.keelo.pnl >= 0 ? "+" : "-"}${Math.abs(t.keelo.pnl).toFixed(2)} {t.keelo.status}</span> : "—"}</td>
                  </tr>))}</tbody></table>
              {detail.tokens.length === 0 ? <div className="ko-empty">No tokens in this window.</div> : null}
            </div>
            {detail.total > detail.pageSize ? (
              <p className="wr-pages">{page > 0 ? <Link href={q(win, sort, sel.address, page - 1)}>← Newer</Link> : null} Page {page + 1} of {Math.ceil(detail.total / detail.pageSize)} {(page + 1) * detail.pageSize < detail.total ? <Link href={q(win, sort, sel.address, page + 1)}>Older →</Link> : null}</p>
            ) : null}
          </section>
        ) : null}

        <section className="ko-sec">
          <h2>Wallets · {win === "all" ? "all time" : `last ${win}`} (by first buy)</h2>
          <div className="ko-scroll">
            <table className="ko-t"><thead><tr><th>Wallet</th><th>Tokens</th><th>First in</th><th>Intel</th><th>Locks</th><th>Hit 2x</th><th>Hit 5x</th><th>Rugged</th><th>Med peak</th><th>Med now</th><th>Keelo</th><th>Last buy</th></tr></thead>
              <tbody>{ws.map((w) => (
                <tr key={w.address} className={w.address === sel?.address ? "wr-sel" : w.enabled ? "" : "wr-offrow"}>
                  <td><Link href={q(win, sort, w.address)}><b>{w.label}</b></Link> <small className="wr-dim">{short(w.address)}{w.enabled ? "" : " · off"}</small></td>
                  <td>{w.tokens}</td><td>{w.first}</td><td>{w.intel}</td><td>{w.locks}</td>
                  <td className={w.hit2x ? "up" : ""}>{w.hit2x} <small className="wr-dim">{pct(w.hit2x, w.scored)}</small></td>
                  <td>{w.hit5x}</td>
                  <td className={w.rugged ? "dn" : ""}>{w.rugged} <small className="wr-dim">{pct(w.rugged, w.scored)}</small></td>
                  <td>{xx(w.medPeakX)}</td><td>{xx(w.medNowX)}</td>
                  <td>{w.keeloTrades ? `${w.keeloPnl >= 0 ? "+" : "-"}$${Math.abs(w.keeloPnl).toFixed(0)} (${w.keeloTrades})` : "—"}</td>
                  <td>{ist(w.lastBuyAt)}</td>
                </tr>))}</tbody></table>
          </div>
          <p className="wr-note">Tap a wallet to see its tokens, then a token for its full data. Ref MC = Keel Intel entry MC, else the token&apos;s first-seen MC. Peak = Intel peak since entry, else ATH since first seen. Rugged = now under 0.5x of ref MC, or liquidity under $500. A token bought by several wallets counts for each. Disable = soft off (stops polling, keeps history, reversible).</p>
        </section>
      </div>
    </main>
  );
}
