"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { usableCap } from "@/lib/ui/reading";
import { GainPill } from "./bits";
import { usd } from "@/lib/ui/format";
import { latestPairList, onlyPumpfunCurve, replaceDeadCurvePairs } from "@/lib/curve-pair";

/**
 * Live market caps for locked tokens. The browser asks DexScreener directly (free, CORS-open, 30 mints per call)
 * while the tab is visible, so the database is never touched. Components subscribe through a tiny shared store.
 */
type Quote = { mcap: number; at: number; dir: -1 | 0 | 1 };
const quotes = new Map<string, Quote>();
const subs = new Set<() => void>();
let version = 0;
const subscribe = (fn: () => void) => (subs.add(fn), () => void subs.delete(fn));
const emit = () => {
  version++;
  subs.forEach((fn) => fn());
};
const useVersion = () => useSyncExternalStore(subscribe, () => version, () => 0);

type Pair = { chainId?: string; dexId?: string; baseToken?: { address?: string }; marketCap?: number; fdv?: number; liquidity?: { usd?: number } };

async function poll(mints: string[], signal: AbortSignal) {
  const updates = new Map<string,Quote>();
  for (let i = 0; i < mints.length; i += 30) {
    const res = await fetch("https://api.dexscreener.com/tokens/v1/solana/" + mints.slice(i, i + 30).join(","), { signal });
    if (!res.ok) throw new Error(String(res.status));
    let pairs = (await res.json()) as Pair[];
    // CRY-224: /tokens/v1 can return only the dead pumpfun curve pair of a graduated token. Re-read those mints
    // from /latest/dex/tokens (all pairs) and use the real pool. If that read fails, skip them this round.
    const batch = mints.slice(i, i + 30);
    const curveOnly = batch.filter((m) => onlyPumpfunCurve(m, pairs));
    if (curveOnly.length) {
      let latest: Pair[] | null = null;
      try {
        const alt = await fetch("https://api.dexscreener.com/latest/dex/tokens/" + curveOnly.join(","), { signal });
        if (alt.ok) latest = latestPairList<Pair>(await alt.json());
      } catch {
        latest = null;
      }
      pairs = latest
        ? replaceDeadCurvePairs(batch, pairs, latest)
        : pairs.filter((p) => !curveOnly.includes(p.baseToken?.address ?? ""));
    }
    const best = new Map<string, Pair>();
    for (const p of pairs) {
      const m = p.baseToken?.address;
      if (!m || !usableCap(p,m,batch)) continue;
      const cur = best.get(m);
      if (!cur || (p.liquidity?.usd ?? 0) > (cur.liquidity?.usd ?? 0)) best.set(m, p);
    }
    for (const [m, p] of best) {
      const mcap = p.marketCap!;
      const prev = quotes.get(m);
      updates.set(m, { mcap, at: Date.now(), dir: !prev || prev.mcap === mcap ? 0 : mcap > prev.mcap ? 1 : -1 });

    }
  }
  if (signal.aborted) return;
  for (const mint of mints) {
    const update = updates.get(mint);
    if (update) quotes.set(mint,update);
    else quotes.delete(mint);
  }
  emit();
  return updates.size;

}

/** Mount once per page with the locked mints on screen. Polls every ~12s while visible, backs off on errors. */
export function LivePoller({ mints, seconds = 12 }: { mints: string[]; seconds?: number }) {
  const key = [...new Set(mints)].sort().join(",");
  const [state, setState] = useState<"live" | "paused" | "retry" | "stored" | "partial">("stored");
  useEffect(() => {
    const list = key ? key.split(",") : [];
    if (!list.length) return;
    let stopped = false;
    let busy = false;
    const clearQuotes = () => {
      for (const mint of list) quotes.delete(mint);
      emit();
    };
    let timer: number | undefined;
    let wait = seconds * 1000;
    let ctl = new AbortController();
    const tick = async () => {
      if (stopped || busy) return;
      if (document.visibilityState !== "visible") {
        setState("paused");
        timer = window.setTimeout(tick, 2000);
        return;
      }
      busy = true;
      ctl = new AbortController();
      const timeout = window.setTimeout(()=>ctl.abort(),8000);
      try {
        const count = await poll(list, ctl.signal);
        if (stopped) return;
        if (ctl.signal.aborted) throw new Error("Quote expired");
        wait = seconds * 1000;
        setState(count===list.length ? "live" : count ? "partial" : "stored");
      } catch {
        if (stopped) return;
        clearQuotes();
        wait = Math.min(wait * 2, 60000);
        setState("retry");
      } finally {busy=false;window.clearTimeout(timeout);}
      if (!stopped) timer = window.setTimeout(tick, wait);
    };
    const onVisible = () => {
      if (document.visibilityState !== "visible") {
        ctl.abort();
        clearQuotes();
        setState("paused");
      } else if (!stopped && !busy) {
        window.clearTimeout(timer);
        timer = window.setTimeout(tick, 0);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      ctl.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key, seconds]);
  if (!key) return null;
  return (
    <span className="live-badge" data-state={state} title="Locked-token prices update from DexScreener every ~12 seconds while this tab is open">
      <i /> {state === "live" ? "Live prices" : state === "paused" ? "Paused" : state === "partial" ? "Partial live data" : "Stored prices"}
    </span>
  );
}

function useQuote(mint: string, live: boolean) {
  useVersion();
  return live ? quotes.get(mint) : undefined;
}

/** Market cap that follows the live quote and flashes green/red on a change. */
export function LiveMc({ mint, mcap, live }: { mint: string; mcap: number | null; live: boolean }) {
  const q = useQuote(mint, live);
  const value = q?.mcap ?? mcap;
  return (
    <span key={q?.at} className={q && q.dir ? "live-flash " + (q.dir > 0 ? "up" : "down") : undefined} data-live={q ? "1" : undefined}>
      {usd(value)}
    </span>
  );
}

/** Gain since the lock MC, recomputed from the live quote. */
export function LiveGain({ mint, x, base, live }: { mint: string; x: number | null; base: number | null; live: boolean }) {
  const q = useQuote(mint, live);
  const value = q && base && base > 0 ? q.mcap / base : x;
  return (
    <span key={q?.at} className={q && q.dir ? "live-flash " + (q.dir > 0 ? "up" : "down") : undefined}>
      <GainPill x={value} />
    </span>
  );
}
