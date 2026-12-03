"use client";

import { useEffect, useState } from "react";
import type { ChanakyaToken as Token } from "@/lib/db/chanakya";
import { load, money, price, timestamp, tokenLabel } from "./token-view";

type Snapshot = { id: string; checked_at: string; stage: string; market: { priceUsd?: number; mcapUsd?: number; observedAt?: string; source?: string } };
type History = { snapshots: Snapshot[]; nextBefore: string | null };

export function HistoryPanel({ token }: { token: Token }) {
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    load<History>(new URLSearchParams({ mint: token.mint }), controller.signal)
      .then(setHistory).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [token.mint]);

  async function more() {
    if (!history?.nextBefore || busy) return;
    setBusy(true);
    setError(false);
    try {
      const next = await load<History>(new URLSearchParams({ mint: token.mint, before: history.nextBefore }));
      setHistory({ ...next, snapshots: [...history.snapshots, ...next.snapshots] });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return <div className="ck-history">
    <div className="ck-history-head">
      <div><strong>{tokenLabel(token)} snapshots</strong><p className="ck-mono">{token.mint}</p></div>
      <div><small>Locked entry · {token.source}</small><p>{money(token.entry_price, price)} / {money(token.entry_mcap)} MC · {timestamp(token.quote_at)}</p></div>
    </div>
    {error && <p role="alert">Snapshot history could not be loaded.</p>}
    {!history && !error && <p role="status">Loading snapshots…</p>}
    {history && (history.snapshots.length ? <div className="ck-samples">
      <table><thead><tr><th>Observed (IST)</th><th>Price</th><th>Market cap</th><th>Source</th></tr></thead>
        <tbody>{history.snapshots.map(sample => <tr key={sample.id}>
          <td>{timestamp(sample.market.observedAt ?? sample.checked_at)}</td><td>{money(sample.market.priceUsd, price)}</td>
          <td>{money(sample.market.mcapUsd)}</td><td>{sample.market.source || sample.stage}</td>
        </tr>)}</tbody></table>
    </div> : <p>No subsequent market snapshots available.</p>)}
    {history?.nextBefore && <button type="button" disabled={busy} onClick={more}>{busy ? "Loading…" : "Older snapshots"}</button>}
  </div>;
}

