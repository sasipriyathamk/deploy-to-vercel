"use client";

import { useState } from "react";
import { ExternalLink, Network } from "lucide-react";
import type { ChanakyaToken as Token } from "@/lib/db/chanakya";

const compact = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 });
export const price = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumSignificantDigits: 5 });
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });
const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
export const money = (n: number | null | undefined, format = compact) => n == null ? "—" : format.format(n);
export const pct = (n: number | null) => n == null ? "—" : percent.format(n);
export const multiple = (n: number | null) => n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 2 }) + "×";
export const timestamp = (value: string | null | undefined) => value && Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : "—";
export const tokenLabel = (token: Token) => token.symbol || token.name || token.mint.slice(0, 6);

export async function load<T>(params: URLSearchParams, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/chanakya?" + params, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Could not load Chanakya data.");
  return response.json();
}

export function Avatar({ token }: { token: Token }) {
  const [failed, setFailed] = useState(false);
  if (token.image_url?.startsWith("https://") && !failed) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="ck-avatar" src={token.image_url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  }
  return <span className="ck-avatar ck-avatar-text" aria-hidden="true">{tokenLabel(token).slice(0, 2).toUpperCase()}</span>;
}

export function TokenExternalLinks({ token, withLabel = false }: { token: Token; withLabel?: boolean }) {
  const mint = encodeURIComponent(token.mint);
  const links = [
    { label: "GMGN", href: `https://gmgn.ai/sol/token/${mint}`, Icon: ExternalLink },
    { label: "Deepnets", href: `https://deepnets.ai/token/${mint}`, Icon: Network },
  ];
  return <span className="ck-external-links">{links.map(({ label, href, Icon }) =>
    <a className="ck-gmgn" key={label} href={href} target="_blank" rel="noopener noreferrer"
      aria-label={`Open ${tokenLabel(token)} on ${label} (new tab)`} title={`Open on ${label}`}>
      <Icon size={16} aria-hidden="true" />{withLabel && <span>{label}</span>}
    </a>,
  )}</span>;
}
