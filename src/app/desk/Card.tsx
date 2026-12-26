import { CodexLink } from "@/components/ui/codex-link";
import { DeepnetsCaptureButton } from "@/components/ui/deepnets-capture-button";
import Ratings from "./Ratings";
import Coverage from "./Coverage";
import Image from "next/image";
import { useState } from "react";
import {
  Copy,
  Check,
  ArrowUpRight,
  ShieldCheck,
  Activity,
  Waves,
} from "lucide-react";
import {
  fmt,
  pct,
  money,
  progress,
  score,
  clock,
  type Token,
  type N,
} from "@/lib/desk/model";
import { periods, type Tick } from "./useLiveDexPrices";
import s from "./desk.module.css";
export const tone = (v: N) =>
  v == null || v === 0 ? "" : v > 0 ? s.up : s.down;
function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return <small>Trend · fallback</small>;
  const min = Math.min(...values),
    range = Math.max(...values) - min;
  return (
    <svg
      viewBox="0 0 100 36"
      width="90"
      height="36"
      aria-label="Recorded market caps"
      className={tone(values.at(-1)! - values[0])}
    >
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        points={values
          .map(
            (v, i) =>
              `${2 + (i * 96) / (values.length - 1)},${33 - ((v - min) * 30) / (range || 1)}`,
          )
          .join(" ")}
      />
    </svg>
  );
}
export function grade(t: Token) {
  const a = [t.mintOff, t.freezeOff, t.top, t.bundle, t.dev, t.lp];
  const risks = [
    t.mintOff === false,
    t.freezeOff === false,
    (t.top ?? 0) >= 40,
    (t.bundle ?? 0) >= 25,
    (t.dev ?? 0) >= 10,
    (t.lp ?? 100) < 80,
  ];
  const warn = [
    false,
    false,
    (t.top ?? 0) >= 25,
    (t.bundle ?? 0) >= 10,
    (t.dev ?? 0) >= 5,
    (t.lp ?? 100) < 95,
  ];
  const colors = a.map((v, i) =>
    v == null ? s.warn : risks[i] ? s.down : warn[i] ? s.warn : s.up,
  );
  return {
    colors,
    gaps: a.filter((v) => v == null).length,
    label: colors.includes(s.down)
      ? "Risk"
      : colors.includes(s.warn)
        ? "Caution"
        : "Clear",
  };
}
export function Panels({ t, tick }: { t: Token; tick?: Tick }) {
  const p = tick?.pair,
    b = p?.txns?.h1?.buys ?? t.latest.buys,
    a = p?.txns?.h1?.sells ?? t.latest.sells;
  const g = grade(t),
    hour = p?.volume?.h1,
    five = p?.volume?.m5;
  const auth = (v: boolean | null) =>
    v == null ? fmt(null) : v ? "Revoked" : "Active";
  const share = (v: N) => (v == null ? fmt(null) : fmt(v) + "%");
  const pressure =
    b != null && a != null && b + a > 0
      ? (100 * (b - a)) / (b + a)
      : t.pressure == null
        ? null
        : (2 * t.pressure - 1) * 100;
  return (
    <>
      <h3>Safety · {g.label}</h3>
      <div className={s.metrics}>
        {[
          "Mint",
          "Freeze",
          "Top 10",
          "Bundlers",
          "Dev",
          t.lp == null && t.lockLp != null ? "LP · lock capture" : "LP locked",
        ].map((k, i) => (
          <span key={k}>
            {k}
            <b className={g.colors[i]}>
              {
                [
                  auth(t.mintOff),
                  auth(t.freezeOff),
                  share(t.top),
                  share(t.bundle),
                  share(t.dev),
                  share(t.lp ?? t.lockLp ?? null),
                ][i]
              }
            </b>
          </span>
        ))}
      </div>
      <h3>Momentum</h3>
      <div className={s.metrics}>
        {periods.map((k, i) => (
          <span key={k}>
            {["5m", "1h", "6h", "24h"][i]} price
            <b className={tone(p?.priceChange?.[k] ?? null)}>
              {pct(p?.priceChange?.[k] ?? null)}
            </b>
          </span>
        ))}
        <span>
          5m vs 1h pace
          <b>
            {pct(hour && five != null ? ((12 * five) / hour - 1) * 100 : null)}
          </b>
        </span>
        <span>
          Holders · 30m<b>{pct(t.growth)}</b>
        </span>
      </div>
      <h3>Flow</h3>
      <div className={s.metrics}>
        <span>
          Smart buys · proxy<b>{fmt(t.smart)} wallets</b>SOL · fallback N/A
        </span>
        <span>
          Tracked since lock<b>{t.tracked} buys</b>
          {fmt(t.sol, 3)} SOL
        </span>
        <span>
          Buyer quality<b>{fmt(t.quality)} / 60</b>
        </span>
        <span>
          Net trades · 1h<b>{pct(pressure)}</b>
        </span>
      </div>
    </>
  );
}
export default function Card({
  t,
  tick,
  now,
  open,
  focused,
}: {
  t: Token;
  tick?: Tick;
  now: number;
  open: (edit: boolean) => void;
  focused: boolean;
}) {
  const [copy, set] = useState("Copy mint");
  const p = tick?.pair,
    buys = p?.txns?.h1?.buys ?? t.latest.buys,
    sells = p?.txns?.h1?.sells ?? t.latest.sells,
    mc = p?.marketCap ?? t.latest.mc,
    { gain, deepnets } = score(t, mc),
    r = t.review,
    g = grade(t);
  const mins = Math.max(0, Math.floor((now - t.at) / 60000));
  const image = p?.info?.imageUrl || t.image;
  const links = [
    ["Keel", "/tokens/" + t.mint + "#observations"],
    ["Dex", "https://dexscreener.com/solana/" + t.mint],
    ["Pump", "https://pump.fun/coin/" + t.mint],
    ["X", t.x || p?.info?.socials?.find((a) => a.type === "twitter")?.url],
    ["Web", t.site || p?.info?.websites?.[0]?.url],
    [
      "TG",
      t.telegram || p?.info?.socials?.find((a) => a.type === "telegram")?.url,
    ],
  ];
  return (
    <article
      tabIndex={-1}
      id={"card-" + t.mint}
      className={s.card + " " + (focused ? s.selected : "")}
    >
      <div className={s.row}>
        {image && /^https:\/\//i.test(image) ? (
          <Image
            unoptimized
            src={image}
            width="40"
            height="40"
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
          />
        ) : (
          <strong className={s.avatar}>{t.symbol.slice(0, 2)}</strong>
        )}
        <div className={s.name}>
          <h2>{t.symbol}</h2>
          <small>
            {!t.name || t.name === t.symbol
              ? "Solana · " + clock(t.at).split(",").at(-1)?.trim() + " IST"
              : t.name}
          </small>
        </div>
        <span title={clock(t.at) + " IST"} className={s.pill}>
          {mins < 60
            ? mins + "m"
            : mins < 1440
              ? Math.floor(mins / 60) + "h"
              : Math.floor(mins / 1440) + "d"}{" "}
          locked
        </span>
        {!t.dn && (mc ?? 0) >= 5000 && <DeepnetsCaptureButton mint={t.mint} symbol={t.symbol} confidence={t.lockScore} mc={mc} />}
      </div>
      <div className={s.links}><CodexLink mint={t.mint}/>
        <button
          title={copy}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(t.mint);
              set("Copied");
            } catch {
              set("Select mint");
              window.prompt("Copy mint", t.mint);
            }
          }}
        >
          {t.mint.slice(0, 4)}…{t.mint.slice(-4)}{" "}
          {copy === "Copied" ? <Check size={13} /> : <Copy size={13} />}
        </button>
        {links.map(([k, url]) =>
          url && /^https:\/\//i.test(url) ? (
            <a key={k} href={url} rel="noreferrer" target="_blank">
              {k}
            </a>
          ) : (
            <small
              key={k}
              title="Unavailable · fallback"
              aria-label={k + " unavailable · fallback"}
            >
              {k} –
            </small>
          ),
        )}
      </div>
      <div className={s.row}>
        <div className={s.name}>
          <small>
            {p?.marketCap != null ? "Live MC" : "Stored MC · fallback"}
          </small>
          <div className={s.mc}>{money(mc)}</div>
        </div>
        <Spark
          values={[t.lock, ...t.trail, mc].filter(
            (n): n is number => n != null,
          )}
        />
        <strong className={tone(gain)}>
          {(t.lock ?? 0) > 600000 ? "Log only" : pct(gain)}
        </strong>
        {t.hitAt && <small>2× recorded</small>}
      </div>
      <div className={s.line}>
        <span
          key={tick?.at}
          className={
            tick?.dir === 1 ? s.flashUp : tick?.dir === -1 ? s.flashDown : ""
          }
        >
          {tick?.price == null && t.latest.price == null
            ? "Price unavailable"
            : money(tick?.price ?? t.latest.price)}
          {tick ? "" : t.latest.price != null ? " stored" : ""}
        </span>
        <span>Lock {money(t.lock)}</span>
      </div>
      <div className={s.metrics}>
        <span>
          Liquidity<b>{money(p?.liquidity?.usd ?? t.latest.liq)}</b>
        </span>
        <span>
          1h B / S
          <b>
            {buys == null && sells == null ? (
              <small>Unavailable</small>
            ) : (
              <>
                <i className={s.up}>{buys == null ? "—" : fmt(buys)}</i> /{" "}
                <i className={s.down}>{sells == null ? "—" : fmt(sells)}</i>
              </>
            )}
          </b>
        </span>
        <span>
          Holders<b>{fmt(t.latest.holders)}</b>
        </span>
      </div>
      {periods.some((k) => p?.volume?.[k] != null) ? (
        <div className={s.vol}>
          {periods.map((k, i) => (
            <span key={k}>
              {["5m", "1h", "6h", "24h"][i]} vol
              <b>{p?.volume?.[k] == null ? "N/A" : money(p.volume[k])}</b>
            </span>
          ))}
        </div>
      ) : (
        <small>Volume unavailable · stored fallback</small>
      )}
      <div className={s.line}>
        <span
          className={
            g.label === "Risk" ? s.down : g.label === "Clear" ? s.up : s.warn
          }
        >
          <ShieldCheck size={14} />
          {g.label}
        </span>
        <span>
          <Activity size={14} />
          Momentum {t.momentum == null ? "N/A" : fmt(t.momentum)}
        </span>
        <span className={s.blue}>
          <Waves size={14} />
          {t.tracked} buys
        </span>
      </div>
      <Ratings t={t} mc={mc ?? undefined} />
      <Coverage t={t} tick={tick} now={now} />
      <div className={s.scores}>
        {[t.quality, deepnets, r.manual].map((v, i) => (
          <span key={i}>
            {["Buyer quality", "Deepnets", "Manual"][i]}
            <b>{v == null ? "Unscored" : fmt(v) + (i === 0 ? "/60" : "")}</b>
            <progress max={i === 0 ? 60 : 100} value={v ?? 0} />
          </span>
        ))}
      </div>
      <div className={s.line}>
        <small>
          {r.status} · {progress(r)}/4
          <progress aria-label="Review progress" max={4} value={progress(r)} />
        </small>
        <button onClick={() => open(true)}>Edit</button>
        <button className={s.action} onClick={() => open(false)}>
          Inspect <ArrowUpRight size={16} />
        </button>
      </div>
    </article>
  );
}
