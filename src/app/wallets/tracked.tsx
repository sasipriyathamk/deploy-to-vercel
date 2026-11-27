"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Plus, Trash2 } from "lucide-react";

export type TrackedWallet = {
  address: string;
  label: string;
  enabled: boolean;
  createdAt: string | null;
  lastIngestAt: string | null;
  lastPolledAt: string | null;
  events1h: number;
  events24h: number;
  parked: boolean;
  throttleCount?: number;
  throttled?: boolean;
  noisy?: boolean;
};

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const ago = (iso: string | null) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (!Number.isFinite(m) || m < 0) return "just now";
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

export function TrackedWallets() {
  const [wallets, setWallets] = useState<TrackedWallet[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/tracked-wallets", { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Couldn’t load tracked wallets.");
      setWallets(body.wallets ?? []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t load tracked wallets.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(null);
    }
  };

  const add = () => run("add", async () => {
    const res = await fetch("/api/tracked-wallets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: address.trim(), label: label.trim() || undefined }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? "Couldn’t add this wallet.");
    const added = Number(body.added ?? (body.wallet ? 1 : 0));
    const skipped = Array.isArray(body.errors) ? body.errors.length : 0;
    setAddress("");
    setLabel("");
    if (skipped) setNote(`Added ${added}. ${skipped} skipped${body.errors?.[0]?.error ? ` (${body.errors[0].error})` : ""}.`);
    else if (added > 1) setNote(`Added ${added} wallets, parked at the current tip.`);
    await load();
  });

  const toggle = (w: TrackedWallet) => run(w.address, async () => {
    const res = await fetch("/api/tracked-wallets", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: w.address, enabled: !w.enabled }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? "Couldn’t update this wallet.");
    await load();
  });

  const remove = (w: TrackedWallet) => run(w.address, async () => {
    if (!window.confirm(`Remove ${w.label || short(w.address)} from Keel? It will stop being polled.`)) return;
    const res = await fetch(`/api/tracked-wallets?address=${encodeURIComponent(w.address)}`, { method: "DELETE" });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? "Couldn’t remove this wallet.");
    await load();
  });

  const copy = (a: string) => {
    void navigator.clipboard?.writeText(a);
    setCopied(a);
    setTimeout(() => setCopied(null), 1200);
  };

  return (
    <section className="k-track" aria-labelledby="tracked-wallets-heading">
      <div className="k-track-head">
        <div>
          <h2 id="tracked-wallets-heading">Tracked wallets</h2>
          <p className="k-dim">Keel polls these wallets for new buys only. Paste one address, or several (one per line). Each add parks at the current chain tip — no historical backfill.</p>
        </div>
        <span className="k-dim">{loading && wallets.length === 0 ? "Loading…" : `${wallets.filter((w) => w.enabled).length}/${wallets.length} on`}</span>
      </div>

      {error && <div className="k-note" role="alert">{error}</div>}
      {note && !error && <div className="k-note">{note}</div>}

      <form
        className="k-track-form"
        onSubmit={(e) => { e.preventDefault(); void add(); }}
      >
        <label className="k-search k-track-addr">
          <span className="sr-only">Wallet addresses</span>
          <textarea
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="Solana wallet address (one per line)"
            autoComplete="off"
            spellCheck={false}
            aria-label="Solana wallet addresses"
            rows={address.includes("\n") || address.length > 50 ? 4 : 2}
          />
        </label>
        <label className="k-search k-track-lab">
          <span className="sr-only">Label</span>
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Label (optional, single add)"
            aria-label="Wallet label"
          />
        </label>
        <button className="k-btn k-track-add" type="submit" disabled={busy === "add" || !address.trim()}>
          <Plus size={14} /> {busy === "add" ? "Adding…" : "Add"}
        </button>
      </form>

      <ul className="k-wallets">
        {wallets.map((w) => (
          <li key={w.address} className={`k-wallet${w.enabled ? "" : " off"}`}>
            <div className="k-wallet-id">
              <b>{w.label || short(w.address)}{(w.noisy || w.throttled) ? <span className="k-noisy" title="High-frequency wallet — Keel samples the tip and skips historical backfill">Noisy</span> : null}</b>
              <div className="k-links">
                <span className="k-mono">{short(w.address)}</span>
                <button type="button" className="k-copy" onClick={() => copy(w.address)} aria-label="Copy address">
                  {copied === w.address ? <span className="pos">✓</span> : <Copy size={12} />}
                </button>
              </div>
              <div className="k-dim">
                {w.enabled ? "On" : "Off"} · {w.parked ? "From tip" : "No tip yet"} · polled {ago(w.lastPolledAt)}
                {w.events24h ? ` · ${w.events24h} events/24h` : ""}
                {w.throttleCount ? ` · throttled ${w.throttleCount}×` : ""}
              </div>
            </div>
            <div className="k-wallet-actions">
              <button
                type="button"
                className={`k-chip ${w.enabled ? "only" : ""}`}
                aria-pressed={w.enabled}
                disabled={busy === w.address}
                onClick={() => void toggle(w)}
              >
                {w.enabled ? "Enabled" : "Disabled"}
              </button>
              <button
                type="button"
                className="k-btn k-icon"
                disabled={busy === w.address}
                onClick={() => void remove(w)}
                aria-label={`Remove ${w.label || short(w.address)}`}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </li>
        ))}
        {!loading && wallets.length === 0 && <li className="k-empty">No tracked wallets yet. Add one to start polling new buys.</li>}
      </ul>
    </section>
  );
}
