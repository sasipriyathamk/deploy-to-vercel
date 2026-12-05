import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { loadTrackedWallets } from "@/lib/ui/data";
import { walletReview, walletTokens, windowOf, WINDOWS, type ReviewWindow } from "@/lib/wallets/review";
import { ago, gmgnWallet, istDateTime, istTime, short, usd, xs } from "@/lib/ui/format";
import { Shell } from "@/components/ui/shell";
import { Chip, Stat, Tag, XBadge } from "@/components/ui/bits";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Wallets" };

const PATH: Record<string, string> = { lock: "Lock", intel: "Intel", multi: "Multi", keel: "Keel" };
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");

function href(win: ReviewWindow, wallet?: string) {
  const p = new URLSearchParams({ w: win });
  if (wallet) p.set("wallet", wallet);
  return `/wallets?${p}`;
}

export default async function WalletsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const win = windowOf(sp.w);
  const db = await getDb();
  const [review, tracked] = await Promise.all([walletReview(db, win), loadTrackedWallets(db)]);
  const meta = new Map(tracked.map((w) => [w.address, w]));
  const ws = [...review.wallets].sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label));
  const sel = sp.wallet ? ws.find((w) => w.address === sp.wallet) ?? null : null;
  const detail = sel ? await walletTokens(db, sel.address, win, 0, 50, "time", "desc") : null;
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  const enabled = tracked.filter((w) => w.enabled).length;
  const totalTokens = ws.reduce((a, w) => a + w.tokens, 0);
  return (
    <Shell current="wallets" updatedAt={`${istTime(now)} IST`}>
      <div className="page-h">
        <h1>Tracked wallets</h1>
        <p className="dim">Wallets only bring tokens into Keel; they are never judged. These are the tokens each wallet pulled in and how those tokens did. Read only.</p>
      </div>
      <section className="stats">
        <Stat label="Wallets" value={tracked.length} sub={`${enabled} on · ${tracked.length - enabled} off`} />
        <Stat label="Tokens pulled" value={totalTokens} sub={win === "all" ? "all time" : `last ${win}`} />
        <Stat label="Last poll" value={ago(Math.max(0, ...tracked.map((w) => w.lastPolledAt ?? 0)) || null, now)} sub="ago" />
        <Stat label="Last buy ingested" value={ago(Math.max(0, ...tracked.map((w) => w.lastIngestAt ?? 0)) || null, now)} sub="ago" />
      </section>
      <div className="toolbar">
        <div className="seg">{WINDOWS.map((w) => <Chip key={w} href={href(w, sel?.address)} on={w === win}>{w === "all" ? "All time" : w}</Chip>)}</div>
      </div>

      {sel && detail ? (
        <section className="card pad">
          <div className="sec-h">
            <h2>{sel.label} {sel.enabled ? <Tag kind="win">On</Tag> : <Tag kind="muted">Off</Tag>}</h2>
            <span className="ext"><a href={gmgnWallet(sel.address)} target="_blank" rel="noreferrer">GMGN</a><Link href={href(win)}>Close</Link></span>
          </div>
          <p className="dim">{sel.tokens} tokens · {sel.first} first in · {sel.locks} locks · {sel.intel} Intel · {sel.hit2x} hit 2x · {sel.rugged} rugged · median peak {xs(sel.medPeakX)}</p>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>Token</th><th>Bought (IST)</th><th>Route</th><th className="c">Conf</th><th className="r">Ref MC</th><th className="r">Peak</th><th className="r">Now</th><th></th></tr></thead>
              <tbody>
                {detail.tokens.map((t) => (
                  <tr key={t.mint}>
                    <td><Link href={`/tokens/${t.mint}`}><b>{t.symbol}</b></Link>{t.first ? <Tag kind="muted">first</Tag> : null}</td>
                    <td className="dim">{istDateTime(t.boughtAt)}</td>
                    <td>{PATH[t.path] ?? t.path}{t.multi >= 2 ? ` · x${t.multi}` : ""}</td>
                    <td className="c">{t.conf == null ? "—" : Math.round(t.conf)}</td>
                    <td className="r num">{usd(t.refMcap)}</td>
                    <td className="r"><XBadge x={t.peakX} /></td>
                    <td className="r"><XBadge x={t.nowX} /></td>
                    <td>{t.rug ? <Tag kind="loss">rug</Tag> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {detail.tokens.length === 0 ? <div className="empty">No tokens in this window.</div> : null}
          </div>
          {detail.total > detail.tokens.length ? <p className="note">Showing latest {detail.tokens.length} of {detail.total}.</p> : null}
        </section>
      ) : null}

      <div className="tbl-wrap card">
        <table className="tbl">
          <thead><tr><th>Wallet</th><th className="r">Tokens</th><th className="r">First in</th><th className="r">Locks</th><th className="r">Intel</th><th className="r">Hit 2x</th><th className="r">Rugged</th><th className="r">Med peak</th><th>Last buy</th><th>Polled</th></tr></thead>
          <tbody>
            {ws.map((w) => (
              <tr key={w.address} className={w.address === sel?.address ? "sel" : w.enabled ? undefined : "muted"}>
                <td><Link href={href(win, w.address)} className="tok"><span><b>{w.label}</b><small className="mono">{short(w.address)}{w.enabled ? "" : " · off"}</small></span></Link></td>
                <td className="r num">{w.tokens}</td>
                <td className="r num">{w.first}</td>
                <td className="r num">{w.locks}</td>
                <td className="r num">{w.intel}</td>
                <td className="r num">{w.hit2x} <small className="dim">{pct(w.hit2x, w.scored)}</small></td>
                <td className="r num">{w.rugged} <small className="dim">{pct(w.rugged, w.scored)}</small></td>
                <td className="r"><XBadge x={w.medPeakX} /></td>
                <td className="dim">{w.lastBuyAt ? `${ago(w.lastBuyAt, now)} ago` : "—"}</td>
                <td className="dim">{meta.get(w.address)?.lastPolledAt ? `${ago(meta.get(w.address)!.lastPolledAt, now)} ago` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="note">Ref MC = Keel Intel entry MC, else first-seen MC. Rugged = now under 0.5x of ref MC, or liquidity under $500.</p>
    </Shell>
  );
}
