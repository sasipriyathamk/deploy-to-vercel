/** Display helpers for Keel Intel. Compact, IST, no scientific notation. */

export function mc(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `$${(v / 1e3).toFixed(1)}K`;
  if (a >= 1e3) return `$${(v / 1e3).toFixed(2)}K`;
  return `$${Math.round(v)}`;
}

export function pct(v: number | null | undefined, digits?: number): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const d = digits ?? (Math.abs(v) >= 100 ? 0 : 1);
  return `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;
}

export function plainPct(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(v === 100 || v === 0 ? 0 : 1)}%`;
}

const IST = "Asia/Kolkata";

/** "28 Nov · 4:23 PM" in IST (the page says IST once, in the header). */
export function istStamp(ms: number): string {
  const d = new Date(ms);
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: IST, day: "numeric", month: "short" }).format(d);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: IST, hour: "numeric", minute: "2-digit", hour12: true }).format(d);
  return `${day} · ${time}`;
}

export function istTime(ms: number): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: IST, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(ms));
}

export function ago(fromMs: number, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - fromMs) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

export const gmgnUrl = (mint: string) => `https://gmgn.ai/sol/token/${mint}`;
export const dexUrl = (mint: string) => `https://dexscreener.com/solana/${mint}`;
export const solscanTokenUrl = (mint: string) => `https://solscan.io/token/${mint}`;
export const solscanTxUrl = (sig: string) => `https://solscan.io/tx/${sig}`;
