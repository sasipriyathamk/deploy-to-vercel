/** Display helpers for the app screens (pure; safe on server and client). */
export function usd(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(v / 1e3).toFixed(a >= 1e5 ? 0 : 1)}K`;
  return `$${v.toFixed(0)}`;
}
export function xs(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v >= 100 ? `${v.toFixed(0)}x` : v >= 10 ? `${v.toFixed(1)}x` : `${v.toFixed(2)}x`;
}
/** Gain from a multiple, e.g. 1.5 -> "+50%". */
export function gainPct(x: number | null | undefined): string {
  if (x == null || !Number.isFinite(x)) return "—";
  const p = (x - 1) * 100;
  const a = Math.abs(p);
  const s = a >= 1000 ? `${(a / 1000).toFixed(1)}K` : a >= 100 ? a.toFixed(0) : a.toFixed(1);
  return `${p >= 0 ? "+" : "−"}${s}%`;
}
export function tone(x: number | null | undefined): "up" | "down" | "flat" {
  if (x == null || !Number.isFinite(x)) return "flat";
  return x > 1.0005 ? "up" : x < 0.9995 ? "down" : "flat";
}
export function ago(t: number | null | undefined, now: number): string {
  if (!t) return "—";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = m / 60;
  if (h < 24) return `${h < 10 ? h.toFixed(1).replace(/\.0$/, "") : Math.round(h)}h`;
  return `${Math.round(h / 24)}d`;
}
const IST: Intl.DateTimeFormatOptions = { timeZone: "Asia/Calcutta", hour: "numeric", minute: "2-digit", hour12: true };
export function istTime(t: number | null | undefined): string {
  return t ? new Date(t).toLocaleTimeString("en-IN", IST).toUpperCase() : "—";
}
export function istDateTime(t: number | null | undefined): string {
  return t ? new Date(t).toLocaleString("en-IN", { ...IST, day: "numeric", month: "short" }).replace(",", " ·").toUpperCase().replace(/(\d) ([A-Z]{3})/, (_m, d, mo) => `${d} ${mo[0]}${mo.slice(1).toLowerCase()}`) : "—";
}
export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
export const gmgnToken = (mint: string) => `https://gmgn.ai/sol/token/${mint}`;
export const deepnetsToken = (mint: string) => `https://deepnets.ai/token/${mint}`;
export const pumpToken = (mint: string) => `https://pump.fun/coin/${mint}`;
export const gmgnWallet = (a: string) => `https://gmgn.ai/sol/address/${a}`;
