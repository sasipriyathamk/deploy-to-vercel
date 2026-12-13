import Link from "next/link";
import { figureWalletLinks } from "@/lib/figures/store";
import { FigureWalletToggle } from "@/components/ui/figure-wallet-toggle";
import { getDb } from "@/lib/db/index";
import { loadTrackedWallets } from "@/lib/ui/data";
import { walletReview, walletTokens, windowOf, WINDOWS, type ReviewWindow } from "@/lib/wallets/review";
import { ago, gmgnWallet, istDateTime, istTime, short, usd, xs } from "@/lib/ui/format";
import { SortTable, type SortCol, type SortRow } from "@/components/ui/sort-table";
import { Shell } from "@/components/ui/shell";
import { Chip, Stat, Tag, XBadge } from "@/components/ui/bits";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Wallets" };

const PATH: Record<string, string> = { lock: "Lock", intel: "Intel", multi: "Multi", keel: "Keel" };
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");

const TOKEN_COLS: SortCol[] = [
  { label: "Token", sort: "text" }, { label: "Bought (IST)", sort: "num" }, { label: "Route", sort: "text" }, { label: "Conf", cls: "c", sort: "num" }, { label: "Ref MC", cls: "r", sort: "num" },
  { label: "Peak", cls: "r", sort: "num" }, { label: "Now", cls: "r", sort: "num" }, { label: "Rug", sort: "num" },
];
const WALLET_COLS: SortCol[] = [
  { label: "Wallet", sort: "text" }, { label: "Tokens", cls: "r", sort: "num" }, { label: "First in", cls: "r", sort: "num" }, { label: "Locks", cls: "r", sort: "num" }, { label: "Intel", cls: "r", sort: "num" },
  { label: "Hit 2x", cls: "r", sort: "num" }, { label: "Rugged", cls: "r", sort: "num" }, { label: "Med peak", cls: "r", sort: "num" }, { label: "Last buy", sort: "num" }, { label: "Polled", sort: "num" },
];

function href(win: ReviewWindow, wallet?: string) {
  const p = new URLSearchParams({ w: win });
  if (wallet) p.set("wallet", wallet);
  return `/wallets?${p}`;
}

export default async function WalletsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const win = windowOf(sp.w);
  const db = await getDb();
  const [fullReview, allTracked, figureLinks] = await Promise.all([walletReview(db, win), loadTrackedWallets(db), figureWalletLinks(db)]);
  const byAddress = new Map<string, typeof figureLinks>();
  for (const row of figureLinks) {
    const group = byAddress.get(row.address);
    if (group) group.push(row);
    else byAddress.set(row.address, [row]);
  }
  // Disabled wallets that only exist as Public Figures entries are managed on /figures, not listed here.
  const listed = (a: { address: string; enabled: boolean }) => a.enabled || !byAddress.has(a.address);
  const review = { ...fullReview, wallets: fullReview.wallets.filter(listed) };
  const tracked = allTracked.filter(listed);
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
        <p className="dim">Wallets only bring tokens into Keel; they are never judged. These are the tokens each wallet pulled in and how those tokens did.</p>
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
            <SortTable wrap={null} cols={TOKEN_COLS} rows={detail.tokens.map((t): SortRow => ({
              key: t.mint,
              cc: [undefined, "dim", undefined, undefined, "num", undefined, undefined, undefined],
              cells: [
                <><Link href={`/tokens/${t.mint}`}><b>{t.symbol}</b></Link>{t.first ? <Tag kind="muted">first</Tag> : null}</>,
                istDateTime(t.boughtAt), `${PATH[t.path] ?? t.path}${t.multi >= 2 ? ` · x${t.multi}` : ""}`, t.conf == null ? "—" : Math.round(t.conf), usd(t.refMcap),
                <XBadge key="p" x={t.peakX} />, <XBadge key="n" x={t.nowX} />, t.rug ? <Tag kind="loss">rug</Tag> : null,
              ],
              sv: [t.symbol, t.boughtAt, PATH[t.path] ?? t.path, t.conf, t.refMcap, t.peakX, t.nowX, t.rug ? 1 : 0],
            }))} />
            {detail.tokens.length === 0 ? <div className="empty">No tokens in this window.</div> : null}
          </div>
          {detail.total > detail.tokens.length ? <p className="note">Showing latest {detail.tokens.length} of {detail.total}.</p> : null}
        </section>
      ) : null}

      <div className="tbl-wrap card">
        <SortTable wrap={null} cols={WALLET_COLS} rows={ws.map((w): SortRow => ({
          key: w.address,
          cls: w.address === sel?.address ? "sel" : w.enabled ? undefined : "muted",
          cc: [undefined, "num", "num", "num", "num", "num", "num", undefined, "dim", "dim"],
          cells: [
            <div key="w"><Link href={href(win, w.address)} className="tok"><span><b>{w.label}</b><small className="mono">{short(w.address)}{w.enabled ? "" : " · off"}</small></span></Link>
              {byAddress.get(w.address)?.map((f) => <div key={f.slug} className="token-social-links">
                <Link href={`/figures?q=${encodeURIComponent(f.name)}`}>{f.name}</Link>
                {f.socials.map((social, i) => <a key={`${social.url}-${i}`} href={social.url} target="_blank" rel="noreferrer">{social.label}</a>)}
              </div>)}
              {byAddress.has(w.address) ? <FigureWalletToggle key={`${w.address}-${w.enabled}`}
                address={w.address} enabled={w.enabled}
                conflicted={(byAddress.get(w.address)?.length ?? 0) > 1} /> : null}
            </div>,
            w.tokens, w.first, w.locks, w.intel,
            <>{w.hit2x} <small className="dim">{pct(w.hit2x, w.scored)}</small></>, <>{w.rugged} <small className="dim">{pct(w.rugged, w.scored)}</small></>,
            <XBadge key="m" x={w.medPeakX} />, w.lastBuyAt ? `${ago(w.lastBuyAt, now)} ago` : "—", meta.get(w.address)?.lastPolledAt ? `${ago(meta.get(w.address)!.lastPolledAt, now)} ago` : "—",
          ],
          sv: [w.label, w.tokens, w.first, w.locks, w.intel, w.hit2x, w.rugged, w.medPeakX, w.lastBuyAt, meta.get(w.address)?.lastPolledAt ?? null],
        }))} />
      </div>
      <p className="note">Ref MC = Keel Intel entry MC, else first-seen MC. Rugged = now under 0.5x of ref MC, or liquidity under $500.</p>
    </Shell>
  );
}
