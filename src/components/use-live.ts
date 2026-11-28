"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { LiveResponse, LiveRow } from "@/lib/live/types";

/**
 * Poll /api/live while the tab is visible. Returns the latest rows by mint and a ticking `now`
 * (every 5s) so "updated Ns ago" labels stay honest between polls.
 */
export function useLive(scope: "locks" | "board" | "token", everyMs: number, mint?: string) {
  const [rows, setRows] = useState<Map<string, LiveRow>>(new Map());
  const [now, setNow] = useState(() => Date.now());
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);

  useEffect(() => {
    let alive = true;
    const qs = `scope=${scope}${mint ? `&mint=${encodeURIComponent(mint)}` : ""}`;
    const load = async () => {
      if (busy.current || document.visibilityState !== "visible") return;
      busy.current = true;
      try {
        const res = await fetch(`/api/live?${qs}`, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as LiveResponse;
        if (!alive) return;
        setRows(new Map(body.rows.map((r) => [r.m, r])));
        setFetchedAt(body.now);
        setFailed(false);
      } catch {
        if (alive) setFailed(true);
      } finally {
        busy.current = false;
      }
    };
    void load();
    const poll = setInterval(() => void load(), everyMs);
    const tick = setInterval(() => setNow(Date.now()), 5_000);
    const vis = () => { if (document.visibilityState === "visible") { setNow(Date.now()); void load(); } };
    document.addEventListener("visibilitychange", vis);
    return () => { alive = false; clearInterval(poll); clearInterval(tick); document.removeEventListener("visibilitychange", vis); };
  }, [scope, everyMs, mint]);

  return useMemo(() => ({ rows, now, fetchedAt, failed }), [rows, now, fetchedAt, failed]);
}
