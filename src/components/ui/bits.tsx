import Link from "next/link";
import { deepnetsToken, gainPct, gmgnToken, pumpToken, tone, xs } from "@/lib/ui/format";
import type { DeepnetsReview } from "@/lib/ui/deepnets";
import { DeepnetsMark } from "./deepnets-mark";

export function GainPill({ x, big = false }: { x: number | null; big?: boolean }) {
  return <span className={`pill ${tone(x)}${big ? " big" : ""}`}>{gainPct(x)}</span>;
}

export function XBadge({ x }: { x: number | null }) {
  return <span className={`xb ${tone(x)}`}>{xs(x)}</span>;
}

export function ConfBadge({ conf, title }: { conf: number | null; title?: string }) {
  if (conf == null) return <span className="conf none" title={title ?? "Not scored yet"}>—</span>;
  const lvl = conf >= 90 ? "c90" : conf >= 85 ? "c85" : conf >= 80 ? "c80" : "clo";
  return <span className={`conf ${lvl}`} title={title ?? "Confidence"}>{Math.round(conf)}</span>;
}

export function Tag({ kind, children, title }: { kind: "lock" | "intel" | "grad" | "dead" | "muted" | "win" | "loss" | "open"; children: React.ReactNode; title?: string }) {
  return <span className={`tag t-${kind}`} title={title}>{children}</span>;
}

export function ExtLinks({ mint, review }: { mint: string; review?: DeepnetsReview | null }) {
  const pump = mint.endsWith("pump");
  return (
    <span className="ext">
      <a href={gmgnToken(mint)} target="_blank" rel="noopener noreferrer" title="Open on GMGN">GMGN</a>
      <a href={deepnetsToken(mint)} target="_blank" rel="noopener noreferrer" title="Deepnets">
        <img src="/deepnets.svg" alt="" width={12} height={12} />
        Deepnets
      </a>
      {pump ? <a href={pumpToken(mint)} target="_blank" rel="noopener noreferrer" title="Open on pump.fun">pump</a> : null}
      <DeepnetsMark mint={mint} review={review} />
    </span>
  );
}

export function Chip({ href, on, children }: { href: string; on: boolean; children: React.ReactNode }) {
  return <Link href={href} className={`chip${on ? " on" : ""}`} scroll={false} aria-pressed={on}>{children}</Link>;
}

export function Stat({ label, value, sub, toneX }: { label: string; value: React.ReactNode; sub?: React.ReactNode; toneX?: number | null }) {
  return (
    <div className="stat">
      <span className="stat-l">{label}</span>
      <span className={`stat-v${toneX !== undefined ? ` ${tone(toneX)}` : ""}`}>{value}</span>
      {sub ? <span className="stat-s">{sub}</span> : null}
    </div>
  );
}
