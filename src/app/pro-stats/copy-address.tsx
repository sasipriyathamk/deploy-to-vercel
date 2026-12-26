"use client";

import { useState } from "react";
import { short } from "@/lib/ui/format";

export function CopyAddress({ mint, name }: { mint: string; name: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(mint);
      setStatus("copied");
    } catch {
      setStatus("manual");
    }
  }

  return <span className="pro-alert-address">
    <button type="button" title={mint} onClick={copy} aria-label={`Copy contract address for ${name}`}>
      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
        <rect x="5" y="5" width="8" height="8" rx="1.5" />
        <path d="M10 5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v4.5A1.5 1.5 0 0 0 4 10h1" />
      </svg>
      <span>{status === "copied" ? "Copied" : short(mint)}</span>
    </button>
    <span className="pro-alert-sr-only" role="status">{status === "copied" ? "Contract address copied" : ""}</span>
    {status === "manual" ? <input type="text" readOnly aria-label={`Contract address for ${name}`} value={mint}
      ref={(input) => { if (input) { input.focus(); input.select(); } }} /> : null}
  </span>;
}
