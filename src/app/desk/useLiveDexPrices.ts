"use client";
import { useEffect, useState } from "react";
import type { N } from "@/lib/desk/model";
export const periods = ["m5", "h1", "h6", "h24"] as const;
type Pair = {
  chainId: string;
  baseToken: { address: string };
  priceUsd: string;
  marketCap?: number;
  liquidity?: { usd: number };
  volume?: Record<string, number>;
  priceChange?: Record<string, number>;
  txns?: { h1: { buys: number; sells: number } };
  info?: {
    imageUrl: string;
    socials?: { type: string; url: string }[];
    websites?: { url: string }[];
  };
};
export type Tick = { pair: Pair; at: number; dir: number; price: N };
export function selectPairs(pairs: Pair[], keys: string[]) {
  const best = new Map<string, Pair>();
  for (const p of pairs) {
    const m = p.baseToken?.address;
    if (
      p.chainId !== "solana" ||
      !keys.includes(m) ||
      !(Number(p.priceUsd) > 0) ||
      !Number.isFinite(Number(p.priceUsd))
    )
      continue;
    if (
      !best.has(m) ||
      (p.liquidity?.usd ?? 0) > (best.get(m)?.liquidity?.usd ?? 0)
    )
      best.set(m, p);
  }
  return best;
}
export function useLiveDexPrices(mints: string[]) {
  const key = mints.join(",");
  const [status, setStatus] = useState("Connecting");
  const [ticks, set] = useState<Record<string, Tick>>({});
  useEffect(() => {
    let timer: number,
      active: AbortController | undefined,
      errors = 0;
    const keys = key.split(",").filter(Boolean);
    function stop() {
      clearTimeout(timer);
      active?.abort();
    }
    async function poll() {
      stop();
      if (document.hidden) {
        setStatus("Paused");
        return;
      }
      if (!keys.length) {
        setStatus("Idle");
        return;
      }
      const controller = (active = new AbortController());
      try {
        const pairs = new Map<string, Pair>();
        for (let i = 0; i < keys.length; i += 30) {
          const batch = keys.slice(i, i + 30);
          const res = await fetch(
            "https://api.dexscreener.com/latest/dex/tokens/" + batch.join(","),
            {
              signal: AbortSignal.any([
                controller.signal,
                AbortSignal.timeout(9500),
              ]),
              cache: "no-store",
            },
          );
          if (!res.ok) throw Error();
          const data = await res.json();
          if (!Array.isArray(data.pairs) && data.pairs !== null) throw Error();
          selectPairs(data.pairs ?? [], batch).forEach((p, m) =>
            pairs.set(m, p),
          );
        }
        if (controller.signal.aborted) return;
        const at = Date.now();
        set((old) =>
          Object.fromEntries(
            Array.from(pairs, ([m, pair]) => {
              const price = Number(pair.priceUsd);
              return [
                m,
                {
                  price,
                  pair,
                  at,
                  dir: Math.sign(price - (old[m]?.price ?? price)),
                },
              ];
            }),
          ),
        );
        errors = 0;
        setStatus("Live");
      } catch {
        if (controller.signal.aborted) return;
        errors++;
        set({});
        setStatus("Retrying");
      }
      timer = window.setTimeout(
        poll,
        Math.min(60000, 11000 * 2 ** Math.min(3, errors)),
      );
    }
    document.addEventListener("visibilitychange", poll);
    timer = window.setTimeout(poll, 0);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", poll);
    };
  }, [key]);
  return { ticks, status };
}
