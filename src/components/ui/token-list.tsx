import Link from "next/link";
import type { TokenItem } from "@/lib/ui/data";
import { ago, istTime, usd } from "@/lib/ui/format";
import { Avatar } from "./avatar";
import { ConfBadge, ExtLinks, GainPill, Tag, XBadge } from "./bits";

const BASIS: Record<NonNullable<TokenItem["basis"]>, string> = { lock: "since lock", intel: "since Intel", seen: "since first seen" };

function Badges({ t }: { t: TokenItem }) {
  return (
    <span className="badges">
      {t.lock ? <Tag kind="lock" title={`Locked ${istTime(t.lock.at)} IST at conf ${t.lock.conf}`}>Locked {t.lock.conf}</Tag> : null}
      {t.intel ? <Tag kind="intel" title={`Keel Intel ${istTime(t.intel.at)} IST`}>Intel</Tag> : null}
      {t.graduated ? <Tag kind="grad" title="Graduated from the bonding curve">Grad</Tag> : null}
    </span>
  );
}

export function TokenCards({ items, now }: { items: TokenItem[]; now: number }) {
  return (
    <div className="cards">
      {items.map((t) => (
        <article key={t.mint} className="card tcard">
          <Link href={`/tokens/${t.mint}`} className="tcard-main">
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
          <div className="tcard-meta">
            <ConfBadge conf={t.confidence} />
            <Badges t={t} />
            <span className="dim" title="Time since Keel first saw it">{ago(t.seenAt, now)} ago</span>
          </div>
          <div className="tcard-foot">
            <span className="dim">{t.basis ? <>{BASIS[t.basis]} · {usd(t.baseMcap)} · peak <XBadge x={t.peakX} /></> : "no entry MC"}</span>
            <ExtLinks mint={t.mint} />
          </div>
        </article>
      ))}
    </div>
  );
}

export function TokenTable({ items, now }: { items: TokenItem[]; now: number }) {
  return (
    <div className="tbl-wrap card">
      <table className="tbl">
        <thead>
          <tr>
            <th>Token</th><th>Age</th><th className="r">MC</th><th className="c">Conf</th><th>Status</th>
            <th className="r">Entry</th><th className="r">Gain</th><th className="r">Peak</th><th className="r">Links</th>
          </tr>
        </thead>
        <tbody>
          {items.map((t) => (
            <tr key={t.mint}>
              <td>
                <Link href={`/tokens/${t.mint}`} className="tok">
                  <Avatar src={t.image} label={t.symbol} size={32} />
                  <span><b>{t.symbol}</b><small>{t.name ?? ""}</small></span>
                </Link>
              </td>
              <td className="dim" title={`First seen ${istTime(t.seenAt)} IST`}>{ago(t.seenAt, now)}</td>
              <td className="r num">{usd(t.mcap)}</td>
              <td className="c"><ConfBadge conf={t.confidence} /></td>
              <td><Badges t={t} /></td>
              <td className="r dim" title={t.basis ? BASIS[t.basis] : undefined}>{usd(t.baseMcap)}<small className="basis">{t.basis ?? ""}</small></td>
              <td className="r"><GainPill x={t.nowX} /></td>
              <td className="r"><XBadge x={t.peakX} /></td>
              <td className="r"><ExtLinks mint={t.mint} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Performers({ items, now }: { items: TokenItem[]; now: number }) {
  return (
    <section className="perf">
      <div className="sec-h">
        <h2><span className="flame" aria-hidden>▲</span> Running now</h2>
        <span className="dim">Locked tokens above their lock price, ranked by gain since lock</span>
      </div>
      {items.length === 0 ? (
        <div className="card empty">No locked token is above its lock price right now.</div>
      ) : (
        <div className="perf-row">
          {items.map((t, i) => (
            <Link key={t.mint} href={`/tokens/${t.mint}`} className="card pcard">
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
          ))}
        </div>
      )}
    </section>
  );
}
