"use client";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

type Ingest = {
  status: "ok" | "degraded" | "rate_limited" | "unknown";
  calls30m: number;
  errors30m: number;
  rateLimited30m: number;
  last429At: string | null;
  lastOkAt?: string | null;
  stalePoll?: boolean;
  parseRpcPending: number;
  parseRpcOverdue: number;
  lastWalletPollAt: string | null;
  lastParsedBuyAt: string | null;
  lastNewTokenAt: string | null;
};

const LABEL: Record<Ingest["status"], string> = {
  ok: "OK",
  degraded: "Degraded",
  rate_limited: "Rate-limited",
  unknown: "Unknown",
};

const IST = "Asia/Calcutta";

function agoIst(iso: string | null): string {
  if (!iso) return "never";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "never";
  const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
  const rel = sec < 60 ? `${sec}s ago` : sec < 3600 ? `${Math.round(sec / 60)}m ago` : sec < 86400 ? `${Math.round(sec / 3600)}h ago` : `${Math.round(sec / 86400)}d ago`;
  const clock = new Intl.DateTimeFormat("en-IN", { timeZone: IST, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(t));
  return `${rel} (${clock} IST)`;
}

export function HealthBanner() {
  const pathname = usePathname();
  const hidden = pathname?.startsWith("/intel") ?? false;
  const [ingest, setIngest] = useState<Ingest | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (hidden) return;
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        const json = await res.json() as { ingest?: Ingest };
        if (!alive) return;
        if (!res.ok || !json.ingest) throw new Error("bad health");
        setIngest(json.ingest);
        setError(false);
      } catch {
        if (alive) setError(true);
      }
    };
    void load();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 30_000);
    return () => { alive = false; clearInterval(id); };
  }, [hidden]);

  if (hidden) return null;
  const status = error || !ingest ? "unknown" : ingest.status;
  return (
    <div className={`k-health ${status}`} role="status">
      <b>Helius {LABEL[status]}</b>
      {ingest ? (
        <span className="k-health-meta">
          {status === "rate_limited"
            ? `429 ${agoIst(ingest.last429At)}, no successful call since`
            : ingest.rateLimited30m > 0
              ? `${ingest.calls30m} calls in 30m · recovered (last 429 ${agoIst(ingest.last429At)})`
              : ingest.errors30m > 0
                ? `${ingest.errors30m} errors / ${ingest.calls30m} calls in 30m`
                : `${ingest.calls30m} calls in 30m`}
          {status === "degraded" && ingest.stalePoll ? " · wallet poll stale" : ""}
          {ingest.parseRpcOverdue > 0 ? ` · parse backlog ${ingest.parseRpcOverdue}` : ingest.parseRpcPending > 0 ? ` · parse queued ${ingest.parseRpcPending}` : ""}
          {" · "}poll {agoIst(ingest.lastWalletPollAt)}
          {" · "}buy {agoIst(ingest.lastParsedBuyAt)}
          {" · "}token {agoIst(ingest.lastNewTokenAt)}
          {" · "}<a className="k-link" href="/coverage">data coverage</a>
        </span>
      ) : (
        <span className="k-health-meta">{error ? "Couldn’t load ingest status" : "Checking…"}</span>
      )}
    </div>
  );
}
