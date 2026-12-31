import { CodexLink } from "@/components/ui/codex-link";
import Ratings from "./Ratings";
import Coverage from "./Coverage";
import type { DN } from "@/lib/desk/quality";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import dynamic from "next/dynamic";
import {
  clock,
  money,
  fmt,
  pct,
  type Token,
  type Review,
} from "@/lib/desk/model";
import { Ownership } from "@/components/ui/ownership";
import type { Detail } from "@/lib/desk/detail";
import { Panels, grade } from "./Card";
import Manual from "./Manual";
import s from "./desk.module.css";
const Charts = dynamic(() => import("./Charts"), {
  ssr: false,
  loading: () => <p>Loading charts…</p>,
});
export default function Inspect({
  t,
  initial,
  edit,
  close,
  saved,
  onDN,
  now,
}: {
  t: Token;
  initial?: Detail;
  edit: boolean;
  close: () => void;
  saved: (r: Review) => void;
  onDN: (d: DN) => void;
  now: number;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [manual, mode] = useState(edit),
    [data, set] = useState<Detail | null>(initial ?? null),
    [error, fail] = useState(false),
    [attempt, retry] = useState(0);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (initial) return;
    const c = new AbortController();
    fetch("/api/desk/token/" + t.mint, { signal: c.signal })
      .then((res) => {
        if (!res.ok) throw Error();
        return res.json();
      })
      .then(set)
      .catch(() => {
        if (!c.signal.aborted) fail(true);
      });
    return () => c.abort();
  }, [t.mint, attempt, initial]);
  // The bounded exact-mint detail is authoritative for this view; a cache
  // fallback must not bypass its timestamp/sample scope or overwrite totals.
  const v = { ...(data?.t ?? t), dn: t.dn ?? data?.t.dn };
  const theses = data?.theses ?? [];
  const e = data?.evidence;
  const metrics = {
    peak: ["Sampled peak", money(e?.high.mc ?? null)],
    low: ["Sampled low", money(e?.low.mc ?? null)],
    reclaim: ["Sampled reclaim", e?.reclaim ? clock(e.reclaim.at) : "Unobserved"],
    trend: [
      "MC / liquidity",
      pct(e?.delta ?? null) + " / " + pct(e?.depth ?? null),
    ],
    lp: [
      "LP · lock capture",
      v.lockLp != null ? fmt(v.lockLp) + "%" : fmt(null),
    ],
    before: ["Sample pre-lock buys", data?.pre],
    count: ["Retained captures", data?.snapshots.length],
    after: ["Sample post-lock buys", data?.t.tracked],
    confidence: [
      "Confidence · lock → now",
      fmt(v.lockScore) + " → " + fmt(v.auto),
    ],
    liq: ["Liquidity", money(v.latest.liq)],
    holders: ["Holders", fmt(v.latest.holders)],
    coverage: ["Safety inputs", 6 - grade(v).gaps + "/6"],
    concentration: ["Top 10 %", fmt(v.top)],
    floor: ["First lock MC", money(v.lock)],
    current: ["Stored MC", money(v.latest.mc) + " · " + fmt(v.auto) + "/100"],
  };
  return (
    <dialog className={s.modal} ref={dialog} onCancel={close}>
      <div className={s.head}>
        <div className={s.name}>
          <h2>{t.symbol}</h2>
          <small>
            {clock(t.at)} IST · {money(t.lockPrice)} lock price
          </small>
        </div>
        <button onClick={() => mode(false)} aria-pressed={!manual}>
          Intel
        </button>
        <button onClick={() => mode(true)} aria-pressed={manual}>
          Review
        </button>
        <button aria-label="Close" onClick={close}>
          <X size={17} />
        </button>
      </div>
      <p>
        {t.review.updated
          ? "Last edit · " +
            t.review.editor +
            " · " +
            clock(t.review.updated) +
            " IST"
          : "Unedited"}{" "}
        · {t.review.status}
      </p>
      <Ratings t={v} data={data ?? undefined} />
      <Coverage t={v} now={now} />
      <details className={s.replay}>
        <summary>
          FOMO ·{" "}
          {v.fomo?.posts != null
            ? v.fomo.posts +
              " pre-lock theses · " +
              fmt(v.fomo.authors) +
              " authors"
            : "Window unavailable"}
        </summary>
        {v.fomo && (
          <small>
            Captured {clock(v.fomo.at)} IST · {v.fomo.source}
            {v.fomo.at > v.at ? " · retrieved after lock" : ""}
            {v.fomo.capped ? " · partial" : ""}
          </small>
        )}
        {theses.length ? (
          theses.map((post, i) => (
            <p key={i}>
              <b>
                {clock(post.at)} IST ·{" "}
                {post.at <= t.at ? "Before lock" : "After lock"}
              </b>
              {post.text}
            </p>
          ))
        ) : (
          <p>
            No saved thesis text in the retained sample. Counts and manual notes are shown separately.
          </p>
        )}
      </details>
      {data && (
        <details className={s.replay}>
          <summary>
            X research ·{" "}
            {data.social.length
              ? data.social.some((r) => r.pre)
                ? "Pre-lock report saved"
                : "Post-lock only"
              : "No saved report in window"}
          </summary>
          {data.social.map((r, i) => (
            <section key={i}>
              <b>
                {r.pre ? "Available at lock" : "After lock"} · {clock(r.at)} IST
              </b>
              <p>
                {r.searched
                  ? "Mint search completed"
                  : "Mint search unverified"}{" "}
                · {r.exact} sampled exact mint posts · {r.authors} sampled authors · {r.flagged}{" "}
                flagged for spam or promotion · {r.ticker} ticker-only matches
                excluded · {r.sampleN} retained posts{r.capped?" · capped at 200":""}
              </p>
              <div className={s.tabs}>
                {r.links.map((url, j) => (
                  <a key={url} href={url} target="_blank" rel="noreferrer">
                    Post {j + 1} ↗
                  </a>
                ))}
              </div>
            </section>
          ))}
          <small>
            Newest saved report plus last available at lock, where retained. Later findings stay out of earlier decisions. No
            automatic API calls.
          </small>
          <a
            href={
              "https://x.com/search?f=live&q=" +
              encodeURIComponent('"' + t.mint + '"')
            }
            target="_blank"
            rel="noreferrer"
          >
            Search this mint on X ↗
          </a>
        </details>
      )}
      <div hidden={!manual}>
        <Manual t={v} onDN={onDN} saved={saved} story={data?.story ?? ""} />
      </div>
      {!manual && (
        <>
          {data ? (
            <>
              <div className={s.path}>
                <strong>{e?.phase ? `Sampled path · ${e.phase}` : "Insufficient data"}</strong> ·{" "}
                {e
                  ? e.last.source + " · " + clock(e.last.at) + " IST"
                  : "No timed market readings"}
                <div className={s.metrics}>
                  <span>
                    80% floor<b>{money(v.lock ? v.lock * 0.8 : null)}</b>
                  </span>
                  <span>
                    Sampled breach
                    <b>{e?.breach ? clock(e.breach.at) : "Unobserved"}</b>
                  </span>
                  <span>
                    Sampled reclaim
                    <b>{e?.reclaim ? clock(e.reclaim.at) : "Unobserved"}</b>
                  </span>
                  <span>
                    Sampled low<b>{money(e?.low.mc ?? null)}</b>
                    {e && clock(e.low.at)}
                  </span>
                  <span>
                    Sampled peak<b>{money(e?.high.mc ?? null)}</b>
                    {e && clock(e.high.at)}
                  </span>
                  <span>
                    Off peak<b>{pct(e?.dd ?? null)}</b>Book peak{" "}
                    {money(v.bookPeak ?? null)}
                  </span>
                </div>
                {e?.prior && (
                  <p>
                    {Math.round((e.last.at - e.prior.at) / 60000)} min · MC{" "}
                    {pct(e.delta)} · Liquidity {pct(e.depth)}
                  </p>
                )}
                {data.ownership && <Ownership data={data.ownership}/>}
                {data.rankHolders &&
                  data.rankHolders.count !== v.latest.holders && (
                    <p>
                      Holders · stored {fmt(v.latest.holders)} · rank{" "}
                      {fmt(data.rankHolders.count)} at{" "}
                      {clock(data.rankHolders.at)} IST. Sources differ.
                    </p>
                  )}
                <small>
                  Retained sample {clock(Date.parse(data.scope.since))} → {clock(Date.parse(data.scope.asOf))} IST · up to 90d and at most 24h before lock. Captures {data.scope.captures.n}/{data.scope.captures.cap}{data.scope.captures.capped?" (capped)":""} · history {data.scope.history.n}/{data.scope.history.cap}{data.scope.history.capped?" (capped)":""} · trade receipts {data.scope.tradeReceipts.n}/{data.scope.tradeReceipts.cap}{data.scope.tradeReceipts.capped?" (capped)":""}. Not lifetime totals. SOL denotes retained native-balance decreases/increases, not swap spend/proceeds.
                </small>
                <small>
                  {e?.count ?? 0} timed readings · {e?.holes ?? 0} gaps over 30
                  min. Book peaks use separate updates. Capture times below show
                  completion. Phases describe sampled, legacy mixed-source observations only; not validated returns or recommendations.
                </small>
              </div>
              <Charts data={data} />
            </>
          ) : error ? (
            <button
              onClick={() => {
                fail(false);
                retry(attempt + 1);
              }}
            >
              Retry history
            </button>
          ) : (
            <p>Loading history…</p>
          )}
          <div className={s.metrics}>
            <span>
              Lock price<b>{money(v.lockPrice)}</b>
            </span>
            <span>
              First seen · IST<b>{v.first ? clock(v.first) : fmt(null)}</b>
            </span>
            <span>
              Stored MC · IST
              <b>{v.latest.at ? clock(v.latest.at) : fmt(null)}</b>
            </span>
          </div>
          <Panels t={v} retainedSample={data!=null} />
          {data && (
            <>
              <div className={s.tabs}>
                <a
                  href={"https://deepnets.ai/token/" + t.mint}
                  target="_blank"
                  rel="noreferrer"
                >
                  Deepnets ↗
                </a>
                <CodexLink mint={t.mint}/><a
                  href={"https://gmgn.ai/sol/token/" + t.mint}
                  target="_blank"
                  rel="noreferrer"
                >
                  GMGN ↗
                </a>
              </div>
              <h2 className={s.section}>Evidence thesis</h2>
              <small>Stored readings · no live provider queries</small>
              {Object.entries(data.thesis).map(([k, lines]) => (
                <section key={k}>
                  <h3>{k}</h3>
                  {lines.map((l) => (
                    <a key={l.id} className={s.cite} href={"#metric-" + l.id}>
                      {l.text} ↗
                    </a>
                  ))}
                </section>
              ))}
              <div className={s.metrics}>
                {Object.entries(metrics).map(([k, [name, value]]) => (
                  <span key={k} id={"metric-" + k}>
                    {name}
                    <b>{value}</b>
                  </span>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </dialog>
  );
}
