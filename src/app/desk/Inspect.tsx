import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import dynamic from "next/dynamic";
import { clock, money, fmt, type Token, type Review } from "@/lib/desk/model";
import type { Detail } from "@/lib/desk/detail";
import type { Tick } from "./useLiveDexPrices";
import { Panels, grade } from "./Card";
import Manual from "./Manual";
import s from "./desk.module.css";
const Charts = dynamic(() => import("./Charts"), {
  ssr: false,
  loading: () => <p>Loading charts…</p>,
});
export default function Inspect({
  t,
  tick,
  edit,
  close,
  saved,
}: {
  t: Token;
  tick?: Tick;
  edit: boolean;
  close: () => void;
  saved: (r: Review) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [manual, mode] = useState(edit),
    [data, set] = useState<Detail | null>(null),
    [error, fail] = useState(false),
    [attempt, retry] = useState(0);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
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
  }, [t.mint, attempt]);
  const v = data?.t ?? t;
  const metrics = {
    before: ["Pre-lock buys", data?.pre],
    count: ["Captures", data?.snapshots.length],
    after: ["Post-lock buys", v.tracked],
    confidence: ["Lock confidence", fmt(v.lockScore)],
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
      <div hidden={!manual}>
        <Manual t={t} saved={saved} story={data?.story ?? ""} />
      </div>
      {!manual && (
        <>
          {data ? (
            <Charts data={data} />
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
          <Panels t={v} tick={tick} />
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
                <a
                  href={"https://gmgn.ai/sol/token/" + t.mint}
                  target="_blank"
                  rel="noreferrer"
                >
                  GMGN ↗
                </a>
              </div>
              <h2 className={s.section}>Evidence thesis</h2>
              <small>Stored readings · live ticks excluded</small>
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
