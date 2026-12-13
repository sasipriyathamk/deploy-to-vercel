"use client";

import { useMemo, useState, type ReactNode } from "react";

export type SortCol = {
  label: string;
  cls?: string;
  /** "num" | "text" makes the header clickable; omit for a plain header. */ sort?:
    "num" | "text";
  title?: string;
};
export type SortRow = {
  key: string;
  cls?: string;
  cells: ReactNode[];
  /** Extra class per cell (e.g. "num", "dim"). */ cc?: (string | undefined)[];
  title?: (string | undefined)[];
  /** One sortable value per column (null sorts last). */ sv: (
    number | string | null
  )[];
};

/**
 * Click a header to sort, click again to flip. Numbers start high to low, text starts A to Z.
 * Before any click the rows keep the order the page sent. Empty values always sort last.
 */
export function SortTable({
  cols,
  rows,
  className = "tbl",
  wrap = "tbl-wrap card",
}: {
  cols: SortCol[];
  rows: SortRow[];
  className?: string;
  wrap?: string | null;
}) {
  const [sort, setSort] = useState<{ i: number; dir: 1 | -1 } | null>(null);
  const view = useMemo(() => {
    if (!sort) return rows;
    const { i, dir } = sort;
    const text = cols[i]?.sort === "text";
    return rows
      .map((r, n) => ({ r, n }))
      .sort((a, b) => {
        const x = a.r.sv[i] ?? null;
        const y = b.r.sv[i] ?? null;
        if (x == null && y == null) return a.n - b.n;
        if (x == null) return 1;
        if (y == null) return -1;
        const c = text
          ? String(x).localeCompare(String(y), undefined, {
              sensitivity: "base",
            })
          : Number(x) - Number(y);
        return c === 0 ? a.n - b.n : c * dir;
      })
      .map((o) => o.r);
  }, [rows, sort, cols]);

  const click = (i: number) => {
    const first: 1 | -1 = cols[i]?.sort === "text" ? 1 : -1;
    setSort((s) =>
      s && s.i === i ? { i, dir: (s.dir * -1) as 1 | -1 } : { i, dir: first },
    );
  };

  const sortable = cols.map((c, i) => ({ ...c, i })).filter((c) => c.sort);
  const table = (
    <>
      {sortable.length > 0 && (
        <div className="mobile-sort">
          <label>
            Sort this page{" "}
            <select
              value={sort?.i ?? ""}
              onChange={(e) =>
                e.target.value === ""
                  ? setSort(null)
                  : click(Number(e.target.value))
              }
            >
              <option value="">Default</option>
              {sortable.map((c) => (
                <option key={c.i} value={c.i}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          {sort && (
            <button type="button" onClick={() => click(sort.i)}>
              {sort.dir === 1 ? "Ascending ↑" : "Descending ↓"}
            </button>
          )}
        </div>
      )}
      <table className={className}>
        <thead>
          <tr>
            {cols.map((c, i) => {
              const active = sort?.i === i;
              if (!c.sort)
                return (
                  <th key={i} className={c.cls} title={c.title}>
                    {c.label}
                  </th>
                );
              return (
                <th
                  key={i}
                  className={`${c.cls ?? ""} sortable${active ? " sorted" : ""}`}
                  aria-sort={
                    active
                      ? sort!.dir === 1
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                  title={c.title}
                >
                  <button type="button" onClick={() => click(i)}>
                    {c.label}
                    <span className="arrow" aria-hidden>
                      {active ? (sort!.dir === 1 ? "▲" : "▼") : "↕"}
                    </span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {view.map((r) => (
            <tr key={r.key} className={r.cls}>
              {r.cells.map((cell, i) => (
                <td
                  data-label={cols[i]?.label}
                  key={i}
                  className={
                    [cols[i]?.cls, r.cc?.[i]].filter(Boolean).join(" ") ||
                    undefined
                  }
                  title={r.title?.[i]}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
  return wrap ? <div className={wrap}>{table}</div> : table;
}
