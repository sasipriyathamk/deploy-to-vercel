"use client";

import { useCallback, useEffect, useState } from "react";
import { keelWrite } from "@/lib/write-client";
import { Copy, Pencil, Plus, Trash2 } from "lucide-react";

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

type LineResult = {
  line: number;
  address?: string;
  label?: string;
  status: "added" | "existing" | "error";
  error?: string;
  wallet?: TrackedWallet;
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
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [dup, setDup] = useState<TrackedWallet | null>(null);
  const [dups, setDups] = useState<TrackedWallet[]>([]);
  const [dupName, setDupName] = useState("");
  const [results, setResults] = useState<LineResult[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState("");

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

  const saveName = (walletAddress: string, name: string, key: string) => run(key, async () => {
    if (!name.trim()) throw new Error("Name this wallet before adding it.");
    const res = await keelWrite("/api/tracked-wallets", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: walletAddress, label: name.trim() }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? "Couldn’t save the name.");
    setEditing(null);
    const rest = dups.filter((w) => w.address !== walletAddress);
    setDups(rest);
    const next = rest[0] ?? null;
    setDup(next);
    setDupName(next?.label ?? "");
    setNote(next ? "Name updated. Rename the next wallet that’s already tracked, or skip." : "Name updated.");
    await load();
  });

  const add = () => run("add", async () => {
    setResults(null);
    const res = await keelWrite("/api/tracked-wallets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: address.trim(), label: label.trim() || undefined }),
    });
    const body = await res.json();
    const lines: LineResult[] = Array.isArray(body.results) ? body.results : [];
    if (lines.length) setResults(lines);
    const existMap = new Map<string, TrackedWallet>();
    const take = (w: TrackedWallet | undefined) => { if (w?.address && !existMap.has(w.address)) existMap.set(w.address, w); };
    if (body.wallet && (body.existing || res.status === 409)) take(body.wallet as TrackedWallet);
    if (Array.isArray(body.existing)) body.existing.forEach((w: TrackedWallet) => take(w));
    for (const line of lines) if (line.status === "existing") take(line.wallet);
    const exist = [...existMap.values()];
    if (exist.length) {
      setDups(exist);
      setDup(exist[0] ?? null);
      setDupName(label.trim() || exist[0]?.label || "");
    } else {
      setDups([]);
      setDup(null);
    }
    const added = Number(body.added ?? (body.wallet && res.ok ? 1 : 0));
    if (!res.ok && res.status !== 409 && !lines.length) throw new Error(body.error ?? "Couldn’t add this wallet.");
    if (added) { setAddress(""); setLabel(""); }
    if (lines.length) {
      const nErr = lines.filter((l) => l.status === "error").length;
      const nEx = lines.filter((l) => l.status === "existing").length;
      setNote(`Added ${added}. ${nEx ? `${nEx} already tracked. ` : ""}${nErr ? `${nErr} need a fix. ` : ""}`.trim());
    } else if (res.status === 409) {
      setNote("This wallet is already tracked. Update its name if you want.");
    } else if (added > 1) {
      setNote(`Added ${added} wallets, parked at the current tip.`);
    }
    await load();
  });

  const toggle = (w: TrackedWallet) => run(w.address, async () => {
    const res = await keelWrite("/api/tracked-wallets", {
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
    const res = await keelWrite(`/api/tracked-wallets?address=${encodeURIComponent(w.address)}`, { method: "DELETE" });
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
          <p className="k-dim">Keel polls these wallets for new buys only. Paste many lines as address, name. A single address uses the name field. Each add parks at the current chain tip — no historical backfill.</p>
        </div>
        <span className="k-dim">{loading && wallets.length === 0 ? "Loading…" : error && wallets.length === 0 ? "Unavailable" : `${wallets.filter((w) => w.enabled).length}/${wallets.length} on`}</span>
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
            placeholder={"address, name\naddress, name"}
            autoComplete="off"
            spellCheck={false}
            aria-label="Solana wallet addresses and names"
            rows={address.includes("\n") || address.length > 50 ? 4 : 2}
          />
        </label>
        <label className="k-search k-track-lab">
          <span className="sr-only">Label</span>
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Name (required for a single address)"
            aria-label="Wallet name"
          />
        </label>
        <button className="k-btn k-track-add" type="submit" disabled={busy === "add" || !address.trim()}>
          <Plus size={14} /> {busy === "add" ? "Adding…" : "Add"}
        </button>
      </form>

      {results && results.length > 0 && (
        <ul className="k-paste-results" aria-label="Add results">
          {results.map((r, i) => (
            <li key={`${r.line}-${r.address ?? i}-${r.status}`}>
              {r.status === "added" && <>Added {r.label || short(r.address ?? "")}{r.address ? ` · ${short(r.address)}` : ""}.</>}
              {r.status === "existing" && <>Already tracking {r.wallet?.label || r.label || short(r.address ?? "")}. You can update the name below.</>}
              {r.status === "error" && <>Line {r.line}{r.address ? ` · ${short(r.address)}` : ""}: {r.error}</>}
            </li>
          ))}
        </ul>
      )}

      {dup && (
        <form
          className="k-rename"
          onSubmit={(e) => { e.preventDefault(); void saveName(dup.address, dupName, "dup"); }}
        >
          <span className="k-dim">Already tracking {dup.label || short(dup.address)}. New name:</span>
          <label className="k-search k-track-lab">
            <span className="sr-only">Update name</span>
            <input
              value={dupName}
              onChange={(e) => setDupName(e.target.value)}
              placeholder="Name"
              aria-label="Update existing wallet name"
              autoFocus
            />
          </label>
          <button className="k-btn" type="submit" disabled={busy === "dup" || !dupName.trim()}>
            {busy === "dup" ? "Saving…" : "Save name"}
          </button>
          <button className="k-btn k-icon" type="button" onClick={() => {
            const rest = dups.filter((w) => w.address !== dup.address);
            setDups(rest);
            setDup(rest[0] ?? null);
            setDupName(rest[0]?.label ?? "");
          }}>{dups.length > 1 ? "Skip" : "Cancel"}</button>
        </form>
      )}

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
            {editing === w.address ? (
              <form
                className="k-rename"
                onSubmit={(e) => { e.preventDefault(); void saveName(w.address, editName, w.address); }}
              >
                <label className="k-search k-track-lab">
                  <span className="sr-only">Wallet name</span>
                  <input
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="Name"
                    aria-label="Wallet name"
                    autoFocus
                  />
                </label>
                <button className="k-btn" type="submit" disabled={busy === w.address || !editName.trim()}>
                  {busy === w.address ? "Saving…" : "Save"}
                </button>
                <button className="k-btn k-icon" type="button" onClick={() => setEditing(null)}>Cancel</button>
              </form>
            ) : null}
            <div className="k-wallet-actions">
              <button
                type="button"
                className="k-copy"
                disabled={busy === w.address}
                onClick={() => { setEditing(w.address); setEditName(w.label ?? ""); setDup(null); }}
                aria-label={`Edit name for ${w.label || short(w.address)}`}
              >
                <Pencil size={14} />
              </button>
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
        {!loading && !error && wallets.length === 0 && <li className="k-empty">No tracked wallets yet. Add one to start polling new buys.</li>}
      </ul>
    </section>
  );
}

