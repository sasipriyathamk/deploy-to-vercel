"use client";

import { TokenReturn } from "@/components/token-return";
import { useMemo, useState } from "react";
import { ago, gmgnUrl, istStamp, mc, pct } from "@/lib/intel/format";
import { drawdownPct, gainPct, peakGainPct } from "@/lib/intel/stats";
import { SOURCE_LABEL, tierLabel, tierOf } from "@/lib/intel/tier";
import { SOURCE_SHORT, SOURCE_TEXT, type SourceLabel } from "@/lib/sources/labels";
import type { IntelCard } from "@/lib/intel/types";
import { SocialBadges } from "@/components/socials/badges";

type Key = "sym" | "at" | "cf" | "e" | "c" | "g" | "pk" | "pp" | "dd" | "sp" | "n" | "tier" | "so" | "lc" | "lk" | "age";
type Col = { key: Key; label: string; num: boolean };

const COLS: Col[] = [
  { key: "at", label: "Entry (IST)", num: false },
  { key: "cf", label: "Entry conf", num: true },
  { key: "e", label: "Entry MC", num: true },
  { key: "c", label: "Now MC", num: true },
  { key: "g", label: "Gain since alert", num: true },
  { key: "pk", label: "Peak MC", num: true },
  { key: "pp", label: "Peak since alert", num: true },
  { key: "dd", label: "From peak", num: true },
  { key: "sp", label: "Since peak", num: true },
  { key: "n", label: "Intel", num: true },
  { key: "tier", label: "Tier", num: true },
  { key: "so", label: "Source", num: false },
  { key: "lc", label: "Live conf", num: true },
  { key: "lk", label: "Lock", num: false },
  { key: "age", label: "Age", num: true },
];

const tone = (v: number | null) => (v == null ? "" : v > 0 ? "up" : v < 0 ? "dn" : "");

function peakMc(c: IntelCard): number | null {
  return c.e != null ? Math.max(c.e, c.pk ?? 0, c.c ?? 0) : c.pk;
}

/** Time since the peak MC, ms. Null when the token never traded above its entry (the peak is the entry itself) or the peak time is unknown. */
export function sincePeakMs(c: IntelCard, now: number): number | null {
  if (c.pt == null || c.e == null || !((c.pk ?? 0) > c.e)) return null;
  return Math.max(0, now - c.pt);
}

/** The sortable value of a row for a column. Null sorts last in both directions. */
export function sortValue(c: IntelCard, key: Key, now: number): number | string | null {
  switch (key) {
    case "sym": return c.s.toLowerCase();
    case "at": return c.at;
    case "cf": return c.cf;
    case "e": return c.e;
    case "c": return c.d ? 0 : c.c;
    case "g": return gainPct(c.e, c.c, c.d);
    case "pk": return peakMc(c);
    case "pp": return peakGainPct(c.e, c.pk, c.c);
    case "dd": return drawdownPct(c.e, c.pk, c.c, c.d);
    case "sp": return sincePeakMs(c, now);
    case "n": return c.n1;
    case "tier": return tierOf(c.n1);
    case "so": return c.so;
    case "lc": return c.lc;
    case "lk": return c.lk ? 1 : 0;
    case "age": return c.ta != null ? Math.max(0, now - c.ta) : null;
  }
}

export function sortCards(list: IntelCard[], key: Key, dir: "asc" | "desc", now: number): IntelCard[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...list].sort((a, b) => {
    const x = sortValue(a, key, now), y = sortValue(b, key, now);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    if (typeof x === "string" || typeof y === "string") return String(x).localeCompare(String(y)) * sign;
    return (x - y) * sign;
  });
}

export function IntelTable({ rows, now, onOpen }: { rows: IntelCard[]; now: number; onOpen: (m: string) => void }) {
  const [key, setKey] = useState<Key>("at");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const sorted = useMemo(() => sortCards(rows, key, dir, now), [rows, key, dir, now]);
  const head = (k: Key, label: string, num: boolean, first = false) => (
    <th key={k} scope="col" className={`${first ? "kt-first " : ""}${num ? "kt-num" : ""}`} aria-sort={key === k ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => { if (key === k) setDir(dir === "asc" ? "desc" : "asc"); else { setKey(k); setDir(k === "sym" ? "asc" : "desc"); } }}>
        {label}<i className={key === k ? "on" : ""}>{key === k ? (dir === "asc" ? "▲" : "▼") : "↕"}</i>
      </button>
    </th>
  );
  return (
    <div className="kt-scroll" role="region" aria-label="Keel Intel table" tabIndex={0}>
      <table className="kt">
        <thead><tr>{head("sym", "Token", false, true)}{COLS.map((c) => head(c.key, c.label, c.num))}</tr></thead>
        <tbody>
          {sorted.map((c) => {
            const g = gainPct(c.e, c.c, c.d);
            const p = peakGainPct(c.e, c.pk, c.c);
            const dd = drawdownPct(c.e, c.pk, c.c, c.d);
            const sp = sincePeakMs(c, now);
            return (
              <tr key={c.m} className={c.d ? "kt-dead" : ""} tabIndex={0} onClick={() => onOpen(c.m)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(c.m); } }}>
                <th scope="row" className="kt-first">
                  <span className="kt-sym">{c.s}</span>{c.lo ? <span className="ki-chip ki-chip-log" title="Entry MC above $600K: logged only, not in stats, no alerts">log only</span> : null}
                  <SocialBadges paid={c.paid} cto={c.cto} twitterUrl={c.x} />
                  <a className="ki-ic ki-ic-gmgn kt-ic" href={gmgnUrl(c.m)} target="_blank" rel="noopener noreferrer" aria-label={`${c.s} on GMGN`} title="GMGN" onClick={(e) => e.stopPropagation()}>
                    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M7 4v3M7 17v3M17 7v3M17 14v4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /><rect x="5" y="7" width="4" height="10" rx="1.2" fill="currentColor" /><rect x="15" y="10" width="4" height="4" rx="1.2" fill="currentColor" /></svg>
                  </a>
                </th>
                <td>{istStamp(c.at)}</td>
                <td className="kt-num"><b>{c.cf != null ? Math.round(c.cf) : "—"}</b></td>
                <td className="kt-num">{mc(c.e)}</td>
                <td className={`kt-num ${tone(g)}`}>{c.d ? "dead" : mc(c.c)}</td>
                <td className="kt-num"><TokenReturn value={g} baseline="Intel alert" className={tone(g)} /></td>
                <td className="kt-num">{mc(peakMc(c))}</td>
                <td className="kt-num"><TokenReturn value={p} baseline="Intel alert" peak className={tone(p)} /></td>
                <td className={`kt-num ${tone(dd)}`}>{dd == null ? "—" : pct(dd)}</td>
                <td className="kt-num">{sp == null ? "—" : ago(c.pt!, now)}</td>
                <td className="kt-num">{c.n1}{c.n1 > c.n0 ? <small> ({c.n0})</small> : null}</td>
                <td className="kt-num">{tierOf(c.n1) ? <span className={`ki-chip ki-chip-tier t${tierOf(c.n1)}`}>{tierLabel(c.n1)}</span> : <span className="kt-mut">—</span>}</td>
                <td><span className={`ki-chip ki-chip-src ${c.so}`}>{SOURCE_LABEL[c.so]}</span>{c.ds?.length ? <span className="ki-chip ki-chip-ext" title={`${c.dsf ? `Brought into Keel by ${SOURCE_TEXT[c.dsf as SourceLabel] ?? c.dsf}` : "Brought into Keel by a tracked wallet"}. Listed by: ${c.ds.map((x) => SOURCE_TEXT[x as SourceLabel] ?? x).join(", ")}`}>{SOURCE_SHORT[(c.dsf ?? c.ds[0]) as SourceLabel] ?? c.ds[0]}{c.ds.length > 1 ? ` +${c.ds.length - 1}` : ""}</span> : null}</td>
                <td className="kt-num">{c.lc != null ? Math.round(c.lc) : "—"}</td>
                <td>{c.lk ? <span className="ki-chip ki-chip-lock">Lock</span> : <span className="kt-mut">—</span>}</td>
                <td className="kt-num">{c.ta != null ? ago(c.ta, now) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

