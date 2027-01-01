import { quoteState } from "@/lib/ui/reading";
import { DeepnetsCaptureButton } from "@/components/ui/deepnets-capture-button";
import Link from "next/link";
import { TokenSocialLinks } from "./token-social-links";
import type { MentionSummary } from "@/lib/socials/mentions";
import type { TokenSocialRow } from "@/lib/socials/store";
import { eligibleLockEntry, type TokenItem } from "@/lib/ui/data";
import type { DeepnetsReview } from "@/lib/ui/deepnets";
import { ago, istTime, usd } from "@/lib/ui/format";
import { Avatar } from "./avatar";
import { SortTable, type SortCol, type SortRow } from "./sort-table";
import { ConfBadge, ExtLinks, GainPill, Tag, XBadge } from "./bits";
import { statusLabel } from "@/lib/ui/phase3";



const BASIS: Record<NonNullable<TokenItem["basis"]>, string> = { lock: "since lock", intel: "since Intel", seen: "since first seen" };

function Badges({ t, compact=false }: { t: TokenItem; compact?: boolean }) {
  return (
    <span className="badges">
      <Tag kind={t.status==="rejected_junk"?"loss":"muted"} title={statusLabel(t.status,t.lock).reason}>{statusLabel(t.status,t.lock).label}</Tag>
      {!compact&&<small className="dim">{statusLabel(t.status,t.lock).reason}</small>}
      {t.lock ? <a href={`/tokens/${t.mint}?view=evidence#observations`} aria-label={`Model observations for ${t.symbol}`}><Tag kind="lock" title={`Locked ${istTime(t.lock.at)} IST at conf ${t.lock.conf}`}>Locked {t.lock.conf}</Tag></a> : null}
      {t.lock && !eligibleLockEntry(t.lock.entry, t.lock.relock) ? <Tag kind="muted">{t.lock.relock ? "re-lock" : (t.lock.entry ?? 0) > 15000000 ? "log only" : "out of band"}</Tag> : null}
      {t.intel ? <Tag kind="intel" title={`Keel Intel ${istTime(t.intel.at)} IST`}>Intel</Tag> : null}
      {t.graduated ? <Tag kind="grad" title="Graduated from the bonding curve">Grad</Tag> : null}
    </span>
  );
}

type TokenListProps = {
  items: TokenItem[];
  lockConfidence?: boolean;
  now: number;
  reviews?: Record<string, DeepnetsReview>;
  socials?: Map<string, TokenSocialRow>;
  mentions?: Record<string, MentionSummary>;
  fomoByMint?: Record<string,string>;
  provenanceByMint?: Record<string,string>;
};

function SocialSummary({ mint, summary, social }: { mint: string; summary?: MentionSummary; social?: TokenSocialRow }) {
  const label = summary?.checked
    ? `${summary.confirmed} mint matches · ${summary.possible} possible`
    : "Public mentions";
  return (
    <div className="token-social-summary">
      <TokenSocialLinks social={social} />
      <Link prefetch={false} className="mention-link" href={`/tokens/${mint}?view=evidence#socials`}>{label}</Link>
    </div>
  );
}

export function TokenCards({ items, now, reviews, socials, mentions, lockConfidence, fomoByMint, provenanceByMint }: TokenListProps) {
  return (
    <div className="cards">
      {items.map((t) => (
        <article key={t.mint} className="card tcard">
          <Link prefetch={false} href={`/tokens/${t.mint}`} className="tcard-main">
            <Avatar src={t.image} label={t.symbol} size={44} />
            <span className="tcard-id">
              <span className="sym">{t.symbol}</span>
              <span className="nm">{t.name ?? "—"}</span>
            </span>
            <span className="tcard-mc">
              <span className="mc">{usd(t.mcap)}</span>
              <GainPill x={t.nowX} />
            </span>
          </Link>
          <div className="k-signal">
            <span>{t.basis ? BASIS[t.basis]+" · "+usd(t.baseMcap) : "No baseline"}</span>
            <span>{!t.priceTimeUnknown && t.priceAt && t.priceAt<=now && t.mcap!=null ? "Snapshot · "+ago(t.priceAt,now)+" ago" : quoteState(t.mcap,t.priceTimeUnknown?null:t.priceAt,now)}</span>
          </div>
          <div className="tcard-meta">
            <ConfBadge conf={lockConfidence ? t.lock?.conf ?? null : t.confidence} title={lockConfidence ? "Confidence at lock" : "Current confidence"} />
            <Badges t={t} />
            {t.lock && !reviews?.[t.mint] && t.status === "watching" && (t.mcap ?? 0) >= 5000 && <DeepnetsCaptureButton mint={t.mint} symbol={t.symbol} confidence={t.confidence} mc={t.mcap} />}
            <span className="dim" title="Time since Keel first saw it">{ago(t.seenAt, now)} ago</span>
          </div>
          <details className="k-more">
            <summary>Sources &amp; history</summary>
            <small className="dim">{provenanceByMint?.[t.mint]||"Source unavailable"}</small>
            {fomoByMint?.[t.mint]&&<small className="dim">FOMO cached · {istTime(Date.parse(fomoByMint[t.mint]))} IST</small>}
          <div className="tcard-foot">
            <span className="dim">{t.basis ? <>{BASIS[t.basis]} · {usd(t.baseMcap)} · peak <XBadge x={t.peakX} /></> : "no entry MC"}</span>
            <ExtLinks mint={t.mint} review={reviews?.[t.mint]} />
          </div>
          <SocialSummary mint={t.mint} summary={mentions?.[t.mint]} social={socials?.get(t.mint)} />
          </details>
        </article>
      ))}
    </div>
  );
}

export function TokenTable({ items, now, reviews, socials, mentions, lockConfidence, fomoByMint, provenanceByMint }: TokenListProps) {
  const cols: SortCol[] = [
    { label: "Token", sort: "text" }, { label: "Age", sort: "num", title: "Time since Keel first saw it" }, { label: "MC", cls: "r", sort: "num", title:"Stored market cap; source clock shown below" }, { label: "Conf", cls: "c", sort: "num", title: lockConfidence ? "Confidence at lock" : "Current confidence" },
    { label: "Status", sort: "num", title: "Locked tokens first (by lock confidence), then Intel" }, { label: "Entry", cls: "r", sort: "num" }, { label: "Gain", cls: "r", sort: "num" }, { label: "Peak", cls: "r", sort: "num" }, { label: "Links", cls: "r" },
  ];
  const rows: SortRow[] = items.map((t) => ({
    key: t.mint,
    cc: [undefined, "dim", "num", undefined, undefined, "dim", undefined, undefined, undefined],
    title: [undefined, `First seen ${istTime(t.seenAt)} IST`, undefined, undefined, undefined, t.basis ? BASIS[t.basis] : undefined],
    cells: [
      <Link prefetch={false} key="t" href={`/tokens/${t.mint}`} className="tok">
        <Avatar src={t.image} label={t.symbol} size={32} />
        <span><b>{t.symbol}</b><small>{t.name ?? ""}</small></span>
      </Link>,
      ago(t.seenAt, now), <><span className="terminal-cap">{usd(t.mcap)}</span><small className="terminal-quote" data-state={quoteState(t.mcap,t.priceTimeUnknown?null:t.priceAt,now)}>{quoteState(t.mcap,t.priceTimeUnknown?null:t.priceAt,now)}{!t.priceTimeUnknown&&t.priceAt&&t.priceAt<=now?" · "+ago(t.priceAt,now):""}</small></>, <ConfBadge key="c" conf={lockConfidence ? t.lock?.conf ?? null : t.confidence} title={lockConfidence ? "Confidence at lock" : "Current confidence"} />, <><Badges key="b" t={t} compact /><details className="terminal-row-context"><summary>Source &amp; label</summary><small className="basis">{statusLabel(t.status,t.lock).reason} · {provenanceByMint?.[t.mint]||"Source unavailable"}</small>{fomoByMint?.[t.mint]&&<small className="dim"> FOMO cached · {istTime(Date.parse(fomoByMint[t.mint]))} IST</small>}</details></>,
      <>{usd(t.baseMcap)}<small className="basis">{t.basis ?? ""}</small></>, <GainPill key="g" x={t.nowX} />, <XBadge key="p" x={t.peakX} />, <details key="l" className="terminal-row-links"><summary>Links &amp; research</summary><ExtLinks mint={t.mint} review={reviews?.[t.mint]} />{t.lock && !reviews?.[t.mint] && t.status === "watching" && (t.mcap ?? 0) >= 5000 && <DeepnetsCaptureButton mint={t.mint} symbol={t.symbol} confidence={t.confidence} mc={t.mcap} />}<SocialSummary mint={t.mint} summary={mentions?.[t.mint]} social={socials?.get(t.mint)} /></details>,
    ],
    // Age sorts by first-seen time: high to low is newest first.
    sv: [t.symbol, t.seenAt, t.mcap, lockConfidence ? t.lock?.conf ?? null : t.confidence, t.lock ? 100 + t.lock.conf : t.intel ? 1 : 0, t.baseMcap, t.nowX, t.peakX, null],
  }));
  return <SortTable cols={cols} rows={rows} className="tbl terminal-token-table" />;
}

export function Performers({ items, now, socials, mentions }: TokenListProps) {
  return (
    <section className="perf">
      <div className="sec-h">
        <h2><span className="flame" aria-hidden>▲</span> Above stored lock</h2>
        <span className="dim">Stored market cap above the frozen lock · ranked by stored ratio, not execution</span>
      </div>
      {items.length === 0 ? (
        <div className="card empty">No locked token is above its lock price right now.</div>
      ) : (
        <div className="perf-row">
          {items.map((t, i) => (
            <article key={t.mint} className="card pcard">
              <Link prefetch={false} href={`/tokens/${t.mint}`} className="pcard-main">
                <span className="rank">#{i + 1}</span>
                <span className="pcard-top">
                  <Avatar src={t.image} label={t.symbol} size={36} />
                  <span className="pcard-id"><b>{t.symbol}</b><small>locked {ago(t.lock?.at, now)} ago · conf {t.lock?.conf}</small></span>
                </span>
                <span className="pcard-x">{t.nowX != null ? `${t.nowX >= 10 ? t.nowX.toFixed(1) : t.nowX.toFixed(2)}x` : "—"}</span>
                <span className="pcard-bot">
                  <span>{usd(t.lock?.entry)} → <b>{usd(t.mcap)}</b></span>
                  <GainPill x={t.nowX} />
                </span>
                <span className="pcard-peak dim">peak <XBadge x={t.peakX} /></span>
              </Link>
              <SocialSummary mint={t.mint} summary={mentions?.[t.mint]} social={socials?.get(t.mint)} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
