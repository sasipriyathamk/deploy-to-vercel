import Link from "next/link";
import { figureWalletLinks } from "@/lib/figures/store";
import { FigureWalletToggle } from "@/components/ui/figure-wallet-toggle";
import { getDb } from "@/lib/db/index";
import { loadDeepnetsReviews } from "@/lib/ui/deepnets-data";
import { walletReview, walletTokens, windowOf, WINDOWS, type ReviewWindow } from "@/lib/wallets/review";
import { ago, gmgnWallet, istDateTime, istTime, short, usd, xs } from "@/lib/ui/format";
import { SortTable, type SortCol, type SortRow } from "@/components/ui/sort-table";
import { Shell } from "@/components/ui/shell";
import { classifyWallet, WALLET_TIERS, TIER_INFO, type WalletTier } from "@/lib/wallets/classification";
import styles from "./wallets.module.css";
import { Chip, ConfBadge, ExtLinks, OutcomeTag, Stat, Tag, XBadge } from "@/components/ui/bits";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Wallets" };

const PATH: Record<string, string> = { lock: "Lock", intel: "Intel", multi: "Multi", keel: "Keel" };
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");

const TOKEN_COLS: SortCol[] = [
  { label: "Token", sort: "text" }, { label: "Bought (IST)", sort: "num" }, { label: "Route", sort: "text" }, { label: "Conf", cls: "c", sort: "num" }, { label: "Ref MC", cls: "r", sort: "num" },
  { label: "Peak", cls: "r", sort: "num" }, { label: "Now", cls: "r", sort: "num" }, { label: "Lock result", sort: "text" }, { label: "Weak market", sort: "num" }, { label: "Links", cls: "r" },
];
const WALLET_COLS: SortCol[] = [
  { label: "Wallet", sort: "text" }, { label: "Evidence tier", sort: "text" }, { label: "Tokens", cls: "r", sort: "num" }, { label: "First in", cls: "r", sort: "num" }, { label: "Locks", cls: "r", sort: "num" }, { label: "Intel", cls: "r", sort: "num" },
  { label: "Hit 2x (ref)", cls: "r", sort: "num" }, { label: "Locked 2x", cls: "r", sort: "num" }, { label: "Weak market", cls: "r", sort: "num" }, { label: "Med peak", cls: "r", sort: "num" }, { label: "Last buy", sort: "num" }, { label: "Polled", sort: "num" },
];

function href(win: ReviewWindow, wallet?: string, visibleOnly = false, filters: Record<string, string> = {}) {
  const p = new URLSearchParams({ w: win, ...filters });
  if (wallet) p.set("wallet", wallet);
  if (visibleOnly) p.set("scope", "visible");
  return `/wallets?${p}`;
}

export default async function WalletsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const win = windowOf(sp.w);
  const visibleOnly = sp.scope === "visible";
  const db = await getDb();
  const [fullReview, figureLinks] = await Promise.all([walletReview(db, win, !visibleOnly), figureWalletLinks(db)]);
  const byAddress = new Map<string, typeof figureLinks>();
  for (const row of figureLinks) {
    const group = byAddress.get(row.address);
    if (group) group.push(row);
    else byAddress.set(row.address, [row]);
  }
  const review = fullReview;
  const tracked = fullReview.tracked;
  const meta = new Map(tracked.map((w) => [w.address, w]));
  const ws = [...review.wallets].sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label));
  const status = sp.status === "off" || sp.status === "all" ? sp.status : "on";
  const tier = WALLET_TIERS.includes(sp.tier as WalletTier) ? sp.tier as WalletTier : "";
  const q = (typeof sp.q === "string" ? sp.q : "").trim().slice(0, 100);
  const filters = { status, ...(tier ? { tier } : {}), ...(q ? { q } : {}) };
  const statusRows = ws.filter(w => status === "all" || w.enabled === (status === "on"));
  const counts = Object.fromEntries(WALLET_TIERS.map(t => [t, statusRows.filter(w => classifyWallet(w) === t).length]));
  const filtered = statusRows.filter(w => (!tier || classifyWallet(w) === tier) && (!q || (w.label + " " + w.address).toLowerCase().includes(q.toLowerCase())));
  const pageCount = Math.max(1, Math.ceil(filtered.length / 100));
  const requested = Number(sp.page || 1);
  const page = Number.isSafeInteger(requested) ? Math.max(1, Math.min(pageCount, requested)) : 1;
  const pageRows = filtered.slice((page - 1) * 100, page * 100);
  const sel = sp.wallet ? ws.find((w) => w.address === sp.wallet) ?? null : null;
  const detail = sel ? await walletTokens(db, sel.address, win, 0, 50, "time", "desc", !visibleOnly) : null;
  const detailReviews = detail ? await loadDeepnetsReviews(db, detail.tokens.map(t => t.mint)) : {};
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  const enabled = tracked.filter((w) => w.enabled).length;
  const totalTokens = ws.reduce((a, w) => a + w.tokens, 0);
  const uniqueTokens = new Set(ws.flatMap(w => [...(review.mintsByWallet.get(w.address) ?? [])])).size;
  return (
    <Shell current="wallets" updatedAt={`${istTime(now)} IST`}>
      <div className="page-h">
        <h1>Tracked wallets</h1>
        <p className="dim">Wallets bring tokens into Keel. Evidence tiers describe observed token outcomes in this window and scope, not realized wallet profits or trading quality.</p>
      </div>
      <section className="stats">
        <Stat label="Enabled wallets" value={enabled} sub={`${tracked.length - enabled} off · ${tracked.length} total`} />
        <Stat label="Unique tokens" value={uniqueTokens} sub={win === "all" ? "all time · distinct mints" : `last ${win} · distinct mints`} />
        <Stat label="Wallet-token matches" value={totalTokens} sub={win === "all" ? "all time · overlaps counted" : `last ${win} · overlaps counted`} />
        <Stat label="Last poll" value={ago(Math.max(0, ...tracked.map((w) => w.lastPolledAt ?? 0)) || null, now)} sub="ago" />
        <Stat label="Last buy ingested" value={ago(Math.max(0, ...tracked.map((w) => w.lastIngestAt ?? 0)) || null, now)} sub="ago" />
      </section>
      <div className="toolbar">
        <div className="seg">{WINDOWS.map((w) => <Chip key={w} href={href(w, sel?.address, visibleOnly, filters)} on={w === win}>{w === "all" ? "All time" : w}</Chip>)}</div>
        <div className="seg" aria-label="Token scope"><Chip href={href(win, sel?.address, false, filters)} on={!visibleOnly}>All retained</Chip><Chip href={href(win, sel?.address, true, filters)} on={visibleOnly}>Discovery-visible</Chip></div>
      </div>

      <p className="note">{visibleOnly ? "Discovery-visible tokens (current MC ≥ $5K or unknown)." : "All retained tokens, including those below $5K; purged tokens are unavailable."} Time window is based on the first recorded buy of a token by each wallet. The same token can appear under multiple wallets.</p>
      <section className={styles.controls} aria-label="Wallet evidence filters">
        <div className="seg">{(["on", "off", "all"] as const).map(v => <Chip key={v} href={href(win, undefined, visibleOnly, { ...filters, status: v, tier: "" })} on={status === v}>{v === "on" ? `Enabled · ${enabled}` : v === "off" ? `Disabled · ${tracked.length - enabled}` : "All wallets"}</Chip>)}</div>
        <div className={styles.tiers}>{WALLET_TIERS.map(t => <Link prefetch={false} key={t} href={href(win, undefined, visibleOnly, { ...filters, tier: tier === t ? "" : t })} className={styles.tierCard} aria-pressed={tier === t}>
          <span className={styles[t]}>{t}</span><b>{TIER_INFO[t].label}</b><strong>{counts[t]}</strong><small>{TIER_INFO[t].explanation}</small>
        </Link>)}</div>
        <form action="/wallets" className={styles.search}>
          {visibleOnly && <input type="hidden" name="scope" value="visible"/>}<input type="hidden" name="w" value={win}/><input type="hidden" name="status" value={status}/><input type="hidden" name="tier" value={tier}/>
          <label>Search wallet <input name="q" defaultValue={q} placeholder="Name or address" maxLength={100}/></label><button type="submit">Search</button>
          {(q || tier) && <Link prefetch={false} href={href(win, undefined, visibleOnly, {status})}>Clear filters</Link>}
        </form>
        <p className="note">Tiers use retained token outcomes for the selected window; they are advisory only and never change tracking. Disabled wallets retain all stored history. Sorting applies to the displayed page.</p>
      </section>

      {sel && detail ? (
        <section className="card pad">
          <div className="sec-h">
            <h2>{sel.label} {sel.enabled ? <Tag kind="win">On</Tag> : <Tag kind="muted">Off</Tag>}</h2>
            <span className="ext"><a href={gmgnWallet(sel.address)} target="_blank" rel="noreferrer">GMGN</a><Link prefetch={false} href={href(win, undefined, visibleOnly, {...filters, page: String(page)})}>Close</Link></span>
          </div>
          <p className="dim"><span className={styles[classifyWallet(sel)]}>{classifyWallet(sel)} · {TIER_INFO[classifyWallet(sel)].label}</span> · {sel.tokens} tokens · {sel.first} first in · {sel.locks} locks · {sel.intel} Intel · {sel.hit2x} hit 2x from ref · {sel.lockWins}/{sel.eligibleLocks} eligible locks hit 2x · {sel.rugged} weak market · median peak {xs(sel.medPeakX)}</p>
          <div className="tbl-wrap">
            <SortTable wrap={null} cols={TOKEN_COLS} rows={detail.tokens.map((t): SortRow => ({
              key: t.mint,
              cc: [undefined, "dim", undefined, undefined, "num", undefined, undefined, undefined],
              cells: [
                <><Link prefetch={false} href={`/tokens/${t.mint}`}><b>{t.symbol}</b></Link>{t.first ? <Tag kind="muted">first</Tag> : null}</>,
                istDateTime(t.boughtAt), `${PATH[t.path] ?? t.path}${t.multi >= 2 ? ` · x${t.multi}` : ""}`, <ConfBadge key="c" conf={t.conf} title={t.locked ? "Confidence at lock" : "Current confidence"} />, <>{usd(t.refMcap)}<small className="basis">{t.refKind?.replace("_", " ")}</small></>,
                <XBadge key="p" x={t.peakX} />, <XBadge key="n" x={t.nowX} />, t.lockOutcome ? <OutcomeTag key="o" outcome={t.lockOutcome} /> : "—", t.rug ? <Tag kind="muted">weak</Tag> : "—", <ExtLinks key="l" mint={t.mint} review={detailReviews[t.mint]} mentions /> ,
              ],
              sv: [t.symbol, t.boughtAt, PATH[t.path] ?? t.path, t.conf, t.refMcap, t.peakX, t.nowX, t.lockOutcome, t.rug ? 1 : 0, null],
            }))} />
            {detail.tokens.length === 0 ? <div className="empty">No tokens in this window.</div> : null}
          </div>
          {detail.total > detail.tokens.length ? <p className="note">Showing latest {detail.tokens.length} of {detail.total}.</p> : null}
        </section>
      ) : null}

      <div className="tbl-wrap card">
        <SortTable wrap={null} cols={WALLET_COLS} rows={pageRows.map((w): SortRow => ({
          key: w.address,
          cls: w.address === sel?.address ? "sel" : w.enabled ? undefined : "muted",
          cc: [undefined, undefined, "num", "num", "num", "num", "num", "num", "num", undefined, "dim", "dim"],
          cells: [
            <div key="w"><Link prefetch={false} href={href(win, w.address, visibleOnly, {...filters, page: String(page)})} className="tok"><span><b>{w.label}</b><small className="mono">{short(w.address)}{w.enabled ? "" : " · off"}</small></span></Link>
              {byAddress.get(w.address)?.map((f) => <div key={f.slug} className="token-social-links">
                <Link prefetch={false} href={`/figures?q=${encodeURIComponent(f.name)}`}>{f.name}</Link>
                {f.socials.map((social, i) => <a key={`${social.url}-${i}`} href={social.url} target="_blank" rel="noreferrer">{social.label}</a>)}
              </div>)}
              {byAddress.has(w.address) ? <FigureWalletToggle key={`${w.address}-${w.enabled}`}
                address={w.address} enabled={w.enabled}
                conflicted={(byAddress.get(w.address)?.length ?? 0) > 1} /> : null}
            </div>,
            <span key="tier" className={styles[classifyWallet(w)]} title={TIER_INFO[classifyWallet(w)].explanation}>{classifyWallet(w)} · {!w.enabled ? "Disabled" : w.tokens === 0 ? "No tokens in scope" : TIER_INFO[classifyWallet(w)].label}</span>,
            w.tokens, w.first, w.locks, w.intel,
            <>{w.hit2x} <small className="dim">{pct(w.hit2x, w.scored)}</small></>, <>{w.lockWins}/{w.eligibleLocks} <small className="dim">{pct(w.lockWins, w.eligibleLocks)}</small></>, <>{w.rugged} <small className="dim">{pct(w.rugged, w.scored)}</small></>,
            <XBadge key="m" x={w.medPeakX} />, w.lastBuyAt ? `${ago(w.lastBuyAt, now)} ago` : "—", meta.get(w.address)?.lastPolledAt ? `${ago(meta.get(w.address)!.lastPolledAt, now)} ago` : "—",
          ],
          sv: [w.label, classifyWallet(w), w.tokens, w.first, w.locks, w.intel, w.hit2x, w.lockWins, w.rugged, w.medPeakX, w.lastBuyAt, meta.get(w.address)?.lastPolledAt ?? null],
        }))} />
      </div>
      <div className={styles.pagination}><span>{filtered.length ? `${(page - 1) * 100 + 1}–${Math.min(page * 100, filtered.length)} of ${filtered.length}` : "No matching wallets"}</span>
        {page > 1 && <Link prefetch={false} href={href(win, undefined, visibleOnly, {...filters, page: String(page - 1)})}>Previous</Link>}<span>Page {page} / {pageCount}</span>
        {page < pageCount && <Link prefetch={false} href={href(win, undefined, visibleOnly, {...filters, page: String(page + 1)})}>Next</Link>}
      </div>
      <p className="note">Reference MC = frozen lock MC, else Intel entry MC, else first-seen MC, then first buy MC. Ref performance excludes log-only and ineligible locks; Locked 2x uses the same eligible lock rules as Review. Weak market = current MC below 0.5x reference or liquidity below $500; not proof of a rug.</p>
    </Shell>
  );
}
