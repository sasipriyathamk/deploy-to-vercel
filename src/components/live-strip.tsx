"use client";

import { TokenConfidence } from "@/components/token-confidence";
import type { TokenRow } from "@/lib/tokens/view";
import { useEffect, useState } from "react";
import { compactUsd, fmtTime, signedPct } from "@/lib/format";
import { agoShort } from "@/lib/live/overlay";
import { useLive } from "@/components/use-live";
import type { LiveRow } from "@/lib/live/types";

const tone = (n: number | null | undefined) => (n == null ? "" : n >= 0 ? "pos" : "neg");

/** Live price / peak panel for the token page. Server values first, then /api/live every 15s. */
export function LiveStrip({ mint, initial, row }: { mint: string; initial: LiveRow | null; row: TokenRow }) {
  const live = useLive("token", 15_000, mint);
  const [serverNow, setServerNow] = useState<number | null>(null);
  useEffect(() => { setServerNow(Date.now()); }, []);
  const l = live.rows.get(mint) ?? initial;
  if (!l) return <TokenConfidence row={row} />;
  const lk = l.lk;
  // Lock-based numbers when locked, otherwise since entry.
  const gain = lk ? lk.g : l.g;
  const peakGain = lk ? lk.pg : l.pg;
  const peak = lk ? lk.pk : l.pk;
  const peakAt = lk ? lk.pt : l.pt;
  const dd = lk ? lk.dd : l.dd;
  const now = serverNow == null ? live.now : Math.max(live.now, serverNow);
  return (
    <section className="k-life-panel k-live-strip" aria-live="polite">
      <h2>Live <span className="k-dim">· price updated {agoShort(l.at, now)}{live.failed ? " · refresh failed" : ""}</span></h2>
      <TokenConfidence row={{ ...row, confidence: l.cf === undefined ? row.confidence : l.cf, mcapUsd: l.c, priceAt: l.at }} />
      <dl className="k-grid">
        <div><dt>Price</dt><dd>{compactUsd(l.p)}</dd></div>
        <div><dt>{lk ? "MC gain since lock" : "Gain since entry"}</dt><dd className={tone(gain)}>{signedPct(gain)}</dd></div>
        <div><dt>Peak gain</dt><dd className={tone(peakGain)}>{signedPct(peakGain)}</dd></div>
        <div><dt>Peak MC</dt><dd>{compactUsd(peak)}{peakAt ? ` · ${fmtTime(new Date(peakAt).toISOString())}` : ""}</dd></div>
        <div><dt>Below peak</dt><dd>{dd == null ? "—" : dd < 0.05 ? "at peak" : `−${dd.toFixed(0)}%`}</dd></div>
      </dl>
      <p className="k-dim">Peak uses post-entry candle highs and stored quotes.</p>
    </section>
  );
}

