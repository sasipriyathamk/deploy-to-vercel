"use client";
import { useEffect, useState, useRef } from "react";
import DayReplay from "./DayReplay";
import dynamic from "next/dynamic";
import {
  ChartCandlestick,
  CalendarDays,
  LayoutGrid,
  RefreshCw,
  Download,
} from "lucide-react";
import type { PageData } from "@/lib/desk/read";
import {
  performanceOf,
  stats,
  day,
  score,
  clock,
  fmt,
  pct,
  orders,
  windows,
  filters,
  match,
  compare,
  csv,
  type Review,
  type Scored,
  type Order,
} from "@/lib/desk/model";
import { DESK_PAGE_SIZE } from "@/lib/desk/page-size";
import Card, { tone } from "./Card";
import { useLiveDexPrices } from "./useLiveDexPrices";
import s from "./desk.module.css";
const Inspect = dynamic(() => import("./Inspect"), {
  ssr: false,
  loading: () => <p role="status">Opening review…</p>,
});
function download(date: string, rows: Scored[]) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([csv(rows)], { type: "text/csv;charset=utf-8" }),
  );
  a.download = "keel-" + date + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export default function Desk({ initial }: { initial: PageData }) {
  const [page, set] = useState(initial),
    [rows, setRows] = useState<Scored[] | null>(null),
    [daily, mode] = useState(false);
  const [date, range] = useState("All"),
    [filter, choose] = useState("Everyone"),
    [order, sort] = useState<Order>("at"),
    [offset, position] = useState(0);
  const [busy, loading] = useState(false),
    [error, fail] = useState(""),
    [focus, select] = useState(""),
    [opened, open] = useState<{ mint: string; edit: boolean } | null>(null);
  const [now, time] = useState(initial.now),
    [limit, show] = useState(8);
  const [archive, chooseArchive] = useState("");
  const reviews = useRef(new Map<string, Review>());
  const { ticks, status } = useLiveDexPrices(page.items.map((t) => t.mint));
  useEffect(() => {
    const id = setInterval(() => time(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  async function load(
    d = date,
    f = filter,
    o = order,
    start = 0,
    days = false,
  ) {
    loading(true);
    fail("");
    try {
      if (
        !days &&
        page.total === page.items.length &&
        offset === 0 &&
        (d !== date || o !== order || f !== filter)
      ) {
        range(d);
        choose(f);
        sort(o);
        mode(false);
        select("");
        show(8);
        return;
      }
      const params = new URLSearchParams({
        day: d,
        filter: f,
        order: o,
        offset: String(start),
        limit: String(DESK_PAGE_SIZE),
      });
      const res = await fetch(
        "/api/desk/locked?" + (days ? "summary=1" : params.toString()),
      );
      if (!res.ok) throw Error();
      if (days) {
        setRows((await res.json()).rows);
        mode(true);
      } else {
        const data: PageData = await res.json();
        for (const t of data.items) {
          const r = reviews.current.get(t.mint);
          if (r && r.revision > t.review.revision) t.review = r;
        }
        set(data);
        range(d);
        choose(f);
        sort(o);
        position(start);
        mode(false);
        select("");
        show(8);
        time(Date.now());
      }
    } catch {
      fail("Could not refresh. Showing previous results.");
    } finally {
      loading(false);
    }
  }
  const current = page.items.map((t) =>
    score(t, ticks[t.mint]?.pair.marketCap),
  );
  const byMint = new Map(current.map((r) => [r.mint, r]));
  const visible = page.items
    .filter((t) => match(byMint.get(t.mint)!, date, filter, now))
    .sort((a, b) => compare(byMint.get(a.mint)!, byMint.get(b.mint)!, order));
  const selected = page.items.find((t) => t.mint === opened?.mint);
  const full = rows?.map((r) => byMint.get(r.mint) ?? r);
  const all = page.otherGains
    ? {
        ...page.summary,
        ...performanceOf([...page.otherGains, ...current.map((r) => r.gain)]),
      }
    : full
      ? stats(full)
      : page.summary;
  const groups = new Map<string, Scored[]>();
  if (daily)
    for (const r of full ?? []) {
      const d = day(r.at);
      if (!groups.has(d)) groups.set(d, []);
      groups.get(d)!.push(r);
    }
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (
        opened ||
        daily ||
        busy ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        !visible.length ||
        !["j", "k", "e"].includes(e.key) ||
        (e.target as Element)?.matches("input,select,textarea")
      )
        return;
      e.preventDefault();
      const i = visible.findIndex((t) => t.mint === focus);
      if (e.key === "e") {
        open({ mint: visible[Math.max(0, i)].mint, edit: true });
        return;
      }
      const next = Math.min(
        visible.length - 1,
        Math.max(0, i + (e.key === "j" ? 1 : -1)),
      );
      const m = visible[next].mint;
      select(m);
      show(Math.max(limit, next + 1));
      requestAnimationFrame(() =>
        document.getElementById("card-" + m)?.focus(),
      );
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, [opened, daily, busy, visible, focus, limit]);
  return (
    <div className={s.desk}>
      <header className={s.row}>
        <span className={s.logo}>
          <ChartCandlestick />
        </span>
        <div className={s.name}>
          <h1>Keel Trader Desk</h1>
          <small>Solana · Locked only · IST</small>
          <div><a href="/degen">Degen Mode ↗</a> · <a href="/research/history">Historical research ↗</a></div>
        </div>
        <span className={s.pill + " " + (status === "Live" ? s.up : s.warn)}>
          ● {status}
        </span>
        <button
          aria-label="Refresh locks"
          disabled={busy}
          onClick={() => load(date, filter, order, offset, daily)}
        >
          <RefreshCw size={17} />
        </button>
      </header>
      <div className={s.stats}>
        {[
          "Today",
          "All locks",
          "Priced",
          "Above lock",
          "Median",
          "Best",
          "Avg conf.",
          "To review",
        ].map((k, i) => (
          <span key={k}>
            {k}
            <b
              className={
                [
                  s.blue,
                  "",
                  "",
                  s.up,
                  tone(all.median),
                  tone(all.best),
                  s.blue,
                  s.warn,
                ][i]
              }
            >
              {
                [
                  page.today,
                  page.total,
                  all.priced,
                  all.win == null ? fmt(null) : fmt(all.win) + "%",
                  pct(all.median),
                  pct(all.best),
                  fmt(all.auto),
                  all.pending,
                ][i]
              }
            </b>
          </span>
        ))}
      </div>
      <div className={s.line}>
        <details className={s.method}>
          <summary>Stats · {clock(page.now)} IST</summary>
          <p>
            {page.otherGains || full
              ? "Live prices where available, stored prices elsewhere."
              : "Stored all-time prices."}{" "}
            Performance uses first lock MC and excludes entries above $600K. Above lock measures current positive returns, not Review’s sticky 2x win rate.
            Live sorting applies within each page.
          </p>
        </details>
        <small className={s.keys}>J / K navigate · E edit</small>
      </div>
      <fieldset disabled={busy} className={s.tools}>
        <div>
          <button aria-pressed={!daily} onClick={() => mode(false)}>
            <LayoutGrid size={16} />
            Desk
          </button>
          <button
            aria-pressed={daily}
            onClick={() => load(date, filter, order, 0, true)}
          >
            <CalendarDays size={16} />
            Daily Review
          </button>
        </div>
        {!daily && (
          <>
            <div>
              {windows.map((d) => (
                <button
                  key={d}
                  aria-pressed={d === date}
                  onClick={() => load(d)}
                >
                  {d}
                </button>
              ))}
            </div>
            <select
              aria-label="Performance"
              value={filter}
              onChange={(e) => load(date, e.target.value)}
            >
              {filters.map((k) => (
                <option key={k} value={k}>
                  {k === "Everyone" ? "All outcomes" : k}
                </option>
              ))}
            </select>
            <select
              aria-label="Sort descending"
              value={order}
              onChange={(e) => load(date, filter, e.target.value as Order)}
            >
              {Object.entries(orders).map(([k, v]) => (
                <option key={k} value={k}>
                  {v} ↓
                </option>
              ))}
            </select>
          </>
        )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Loading locks…</p>}
      {daily ? (
        <>
          {[...groups].map(([d, list]) => {
            const x = stats(list);
            return (
              <section key={d}>
                <div className={s.daily}>
                  <button onClick={() => load(d, "Everyone", "at")}>
                    {d} ↗
                  </button>
                  {[
                    "Locks",
                    "Above lock",
                    "Median",
                    "Best",
                    "Worst",
                    "Conf. now",
                    "Manual",
                  ].map((k, i) => (
                    <span key={k}>
                      {k}
                      <b>
                        {
                          [
                            x.count,
                            x.win == null ? fmt(null) : fmt(x.win) + "%",
                            pct(x.median),
                            pct(x.best),
                            pct(x.worst),
                            fmt(x.auto),
                            fmt(x.manual),
                          ][i]
                        }
                      </b>
                    </span>
                  ))}
                  <button onClick={() => download(d, list)}>
                    <Download size={16} />
                    CSV
                  </button>
                </div>
                <DayReplay date={d} />
              </section>
            );
          })}
          <details className={s.replay}>
            <summary>Look up an earlier lock date</summary>
            <label>
              IST day{" "}
              <input
                type="date"
                max={day(now)}
                value={archive}
                onChange={(e) => chooseArchive(e.target.value)}
              />
            </label>
            {archive && <DayReplay key={archive} date={archive} />}
          </details>
          {!groups.size && <p>No locks recorded.</p>}
        </>
      ) : (
        <>
          <div className={s.pager}>
            <small>
              {date} · {visible.length ? offset + 1 : 0}–
              {offset + visible.length} of {page.matches}
            </small>
            {page.matches > DESK_PAGE_SIZE || offset ? (
              <div>
                <button
                  aria-label="Previous page"
                  disabled={busy || !offset}
                  onClick={() => load(date, filter, order, offset - DESK_PAGE_SIZE)}
                >
                  Prev
                </button>
                <button
                  disabled={busy || offset + DESK_PAGE_SIZE >= page.matches}
                  onClick={() => load(date, filter, order, offset + DESK_PAGE_SIZE)}
                >
                  Next
                </button>
              </div>
            ) : null}
          </div>
          <section className={s.grid}>
            {visible.slice(0, limit).map((t) => (
              <Card
                key={t.mint}
                t={t}
                tick={ticks[t.mint]}
                focused={focus === t.mint}
                now={now}
                open={(edit) => {
                  select(t.mint);
                  open({ mint: t.mint, edit });
                }}
              />
            ))}
          </section>
          {!visible.length && <p>No matching locks in this view.</p>}
          {limit < visible.length && (
            <button className={s.more} onClick={() => show(limit + 12)}>
              Show more · {visible.length - limit} left
            </button>
          )}
        </>
      )}
      {selected && opened && (
        <Inspect
          key={selected.mint}
          t={selected}
          now={now}
          onDN={(dn) => {
            const updated = { ...selected, dn };
            set((prev) => ({
              ...prev,
              items: prev.items.map((item) =>
                item.mint === selected.mint ? { ...item, dn } : item,
              ),
            }));
            setRows(
              (old) =>
                old?.map((row) =>
                  row.mint === selected.mint ? score(updated) : row,
                ) ?? null,
            );
          }}
          tick={ticks[selected.mint]}
          edit={opened.edit}
          close={() => open(null)}
          saved={(review) => {
            reviews.current.set(selected.mint, review);
            const updated = { ...selected, review };
            set({
              ...page,
              items: page.items.map((t) => (t === selected ? updated : t)),
              summary: {
                ...page.summary,
                pending:
                  page.summary.pending +
                  stats([score(updated)]).pending -
                  stats([score(selected)]).pending,
              },
            });
            setRows(
              rows?.map((r) =>
                r.mint === updated.mint ? score(updated) : r,
              ) ?? null,
            );
          }}
        />
      )}
    </div>
  );
}
