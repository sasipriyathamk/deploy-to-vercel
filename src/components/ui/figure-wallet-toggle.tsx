"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function FigureWalletToggle({ address, enabled, followEnabled, conflicted }: {
  address: string; enabled: boolean; followEnabled: boolean; conflicted: boolean;
}) {
  const router = useRouter();
  const tracking = enabled || followEnabled;
  const [busy, setBusy] = useState(false);
  const [needsPasscode, setNeedsPasscode] = useState(false);
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<boolean | null>(null);
  const on = saving ?? tracking;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const code = passcode.trim() || sessionStorage.getItem("keel_write_passcode") || "";
      const response = await fetch("/api/figures", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-keel-passcode": code },
        body: JSON.stringify({ address, enabled: !on }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 401 && data.passcode) {
          sessionStorage.removeItem("keel_write_passcode");
          setNeedsPasscode(true);
        }
        setError(data.error ?? "Could not update tracking.");
        return;
      }
      if (code) sessionStorage.setItem("keel_write_passcode", code);
      setSaving(data.enabled);
      setPasscode("");
      setNeedsPasscode(false);
      router.refresh();
    } catch {
      setError("Could not update tracking. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="figure-wallet-control">
      {needsPasscode ? <label>Write passcode <input type="password" value={passcode} onChange={(e) => setPasscode(e.target.value)} required /></label> : null}
      <button type="submit" className="chip" aria-pressed={on} disabled={busy || (conflicted && !on)}>
        {busy ? "Saving…" : on ? "Disable tracking" : "Enable tracking"}
      </button>
      {saving == null && enabled !== followEnabled ? <span className="dim">Partially enabled</span> : null}
      {conflicted ? <span className="dim">Multiple Deepnets attributions</span> : null}
      {error ? <span role="status">{error}</span> : null}
    </form>
  );
}
