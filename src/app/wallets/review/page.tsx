import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { WINDOWS, tokenSortOf, walletReview, walletTokens, windowOf, type TokenSort, type PulledToken, type WalletSummary } from "@/lib/wallets/review";
import { WalletToggle } from "./toggle";
import { NotesPanel } from "@/components/notes/notes-panel";
import { SocialBadges } from "@/components/socials/badges";
import { noteCounts, type NoteCount } from "@/lib/notes";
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

function NoteBadge({ c }: { c: NoteCount | undefined }) {
  if (!c) return null;
  return <span className={`kn-pill${c.verified ? " v" : ""}`} title={`${c.n} note(s), ${c.verified} verified`}>✎{c.n}{c.verified ? ` · ✓${c.lastVerifiedTag ?? "fact"}` : ""}</span>;
}

function q(win: string, sort: string, wallet?: string, page?: number, ts?: string, td?: string) {
  const p = new URLSearchParams({ w: win, s: sort });
  if (wallet) p.set("wallet", wallet);
  if (page) p.set("page", String(page));
  if (ts && ts !== "time") p.set("ts", ts);
  if (td && !(td === "desc" && (!ts || ts === "time"))) p.set("td", td);
  return `/wallets/review?${p}`;
}

const TOKEN_COLS: [TokenSort, string][] = [["symbol", "Token"], ["time", "Bought (IST)"], ["route", "How it entered"], ["conf", "Conf"], ["ref", "Ref MC"], ["peak", "Peak"], ["now", "Now"], ["rug", "Rug"], ["keelo", "Keelo"], ["notes", "Notes"]];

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
  const ts = tokenSortOf(sp.ts);
  const td: "asc" | "desc" = sp.td === "asc" ? "asc" : sp.td === "desc" ? "desc" : ts === "symbol" || ts === "route" ? "asc" : "desc";
  const detail = sel ? await walletTokens(db, sel.address, win, page, 50, ts, td) : null;
  const tq = (p?: number) => q(win, sort, sel?.address, p, ts, td);
  const ws = sortBy(review.wallets, sort);
  const [wNotes, tNotes] = await Promise.all([
    noteCounts(db, "wallet", review.wallets.map((w) => w.address)),
    noteCounts(db, "token", detail?.tokens.map((t) => t.mint) ?? []),
  ]);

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
              <table className="ko-t"><thead><tr>{TOKEN_COLS.map(([k, label]) => {
                const on = ts === k;
                const next = on ? (td === "asc" ? "desc" : "asc") : k === "symbol" || k === "route" ? "asc" : "desc";
                return <th key={k} aria-sort={on ? (td === "asc" ? "ascending" : "descending") : "none"}><Link className={`wr-sort${on ? " on" : ""}`} href={q(win, sort, sel.address, 0, k, next)}>{label}{on ? (td === "asc" ? " ▲" : " ▼") : ""}</Link></th>;
              })}</tr></thead>
                <tbody>{detail.tokens.map((t) => (
                  <tr key={t.mint} className={t.rug ? "wr-rug" : ""}>
                    <td><Link href={`/wallets/review/token/${t.mint}?${new URLSearchParams({ from: sel.address, w: win })}`}>${t.symbol}</Link>{t.first ? <span className="ko-tag">first</span> : null}<NoteBadge c={tNotes.get(t.mint)} /><SocialBadges paid={t.paid} cto={t.cto} twitterUrl={t.x} /></td>
                    <td>{ist(t.boughtAt)}</td>
                    <td>{PATH[t.path]}{t.logOnly ? " · log only" : ""}{t.multi >= 2 ? ` · x${t.multi}` : ""}</td>
                    <td>{t.conf == null ? "—" : Math.round(t.conf)}</td>
                    <td>{mc(t.refMcap)}<small className="wr-dim"> {t.refKind === "intel" ? "intel" : t.refKind === "first_seen" ? "first seen" : t.refKind ?? ""}</small></td>
                    <td className={t.peakX != null && t.peakX >= 2 ? "up" : ""}>{xx(t.peakX)}</td>
                    <td className={t.nowX != null && t.nowX < 1 ? "dn" : "up"}>{xx(t.nowX)}</td>
                    <td>{t.rug ? <b className="dn">rug</b> : ""}</td>
                    <td>{t.keelo ? <span className={t.keelo.pnl >= 0 ? "up" : "dn"}>{t.keelo.pnl >= 0 ? "+" : "-"}${Math.abs(t.keelo.pnl).toFixed(2)} {t.keelo.status}</span> : "—"}</td>
                    <td>{tNotes.get(t.mint)?.n ?? 0}</td>
                  </tr>))}</tbody></table>
              {detail.tokens.length === 0 ? <div className="ko-empty">No tokens in this window.</div> : null}
            </div>
            {detail.total > detail.pageSize ? (
              <p className="wr-pages">{page > 0 ? <Link href={tq(page - 1)}>← Prev</Link> : null} Page {page + 1} of {Math.ceil(detail.total / detail.pageSize)} {(page + 1) * detail.pageSize < detail.total ? <Link href={tq(page + 1)}>Next →</Link> : null}</p>
            ) : null}
            <NotesPanel key={sel.address} type="wallet" target={sel.address} />
          </section>
        ) : null}

        <section className="ko-sec">
          <h2>Wallets · {win === "all" ? "all time" : `last ${win}`} (by first buy)</h2>
          <div className="ko-scroll">
            <table className="ko-t"><thead><tr><th>Wallet</th><th>Tokens</th><th>First in</th><th>Intel</th><th>Locks</th><th>Hit 2x</th><th>Hit 5x</th><th>Rugged</th><th>Med peak</th><th>Med now</th><th>Keelo</th><th>Last buy</th></tr></thead>
              <tbody>{ws.map((w) => (
                <tr key={w.address} className={w.address === sel?.address ? "wr-sel" : w.enabled ? "" : "wr-offrow"}>
                  <td><Link href={q(win, sort, w.address)}><b>{w.label}</b></Link> <small className="wr-dim">{short(w.address)}{w.enabled ? "" : " · off"}</small><NoteBadge c={wNotes.get(w.address)} /></td>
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
