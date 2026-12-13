"use client";

import { useState } from "react";

/** On/off switch for one tracked wallet. Writes go through PATCH /api/figures with the write passcode. */
export function FigureWalletToggle({ address, enabled, conflicted }: { address: string; enabled: boolean; conflicted: boolean }) {
  const [on, setOn] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [needsPasscode, setNeedsPasscode] = useState(false);
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState("");

  async function save(event?: React.FormEvent) {
    event?.preventDefault();
    setBusy(true);
    setError("");
    try {
      const code = passcode.trim() || sessionStorage.getItem("keel_write_passcode") || "";
      const response = await fetch("/api/figures", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-keel-passcode": code },
        body: JSON.stringify({ address, enabled: !on }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 401 && data.passcode) { sessionStorage.removeItem("keel_write_passcode"); setNeedsPasscode(true); }
        setError(data.error ?? "Could not update.");
        return;
      }
      if (code) sessionStorage.setItem("keel_write_passcode", code);
      setOn(data.enabled);
      setPasscode("");
      setNeedsPasscode(false);
    } catch {
      setError("Could not update. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="fwt">
      <button type="button" role="switch" aria-checked={on} aria-label={on ? "Disable tracking" : "Enable tracking"}
        className="fwt-switch" disabled={busy || (conflicted && !on)} onClick={() => (needsPasscode ? undefined : save())}><i /></button>
      {needsPasscode ? <form onSubmit={save} className="fwt-pass">
        <input type="password" value={passcode} onChange={(e) => setPasscode(e.target.value)} placeholder="Write passcode" aria-label="Write passcode" required />
        <button type="submit" disabled={busy}>OK</button>
      </form> : null}
      {error ? <span className="fwt-err" role="status">{error}</span> : null}
    </span>
  );
}
