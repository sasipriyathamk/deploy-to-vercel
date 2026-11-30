"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { keelWrite } from "@/lib/write-client";

/** Soft on/off using the existing tracked-wallet PATCH (enabled flag). Reversible: nothing is deleted, history stays. */
export function WalletToggle({ address, label, enabled }: { address: string; label: string; enabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const click = async () => {
    const msg = enabled
      ? `Disable ${label}? Keel stops polling it for new buys. Its past tokens and history stay, and you can turn it back on any time.`
      : `Turn ${label} back on? Keel resumes polling it.`;
    if (!window.confirm(msg)) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await keelWrite("/api/tracked-wallets", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ address, enabled: !enabled }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Couldn’t update this wallet.");
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <span>
      <button type="button" className={`wr-btn${enabled ? " off" : ""}`} onClick={click} disabled={busy}>{busy ? "…" : enabled ? "Disable wallet" : "Enable wallet"}</button>
      {err ? <small className="dn"> {err}</small> : null}
    </span>
  );
}
