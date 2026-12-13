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
export function useLiveDexPrices(mints: string[], remember = false) {
  const [recent, rememberQuotes] = useState<Record<string, Tick>>({});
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
          const request = async (ids: string[], backup: boolean) => {
            const url = backup
              ? "https://api.dexscreener.com/tokens/v1/solana/"
              : "https://api.dexscreener.com/latest/dex/tokens/";
            const res = await fetch(url + ids.join(","), {
              signal: AbortSignal.any([
                controller.signal,
                AbortSignal.timeout(5500),
              ]),
              cache: "no-store",
            });
            if (res.status === 429) throw new Error("rate");
            if (!res.ok) throw Error();
            const data = await res.json();
            const list = backup ? data : data?.pairs;
            if (!Array.isArray(list) && list !== null) throw Error();
            selectPairs((list ?? []).filter(Boolean), ids).forEach((p, m) =>
              pairs.set(m, p),
            );
          };
          try {
            await request(batch, false);
          } catch (err) {
            if (
              controller.signal.aborted ||
              (err instanceof Error && err.message === "rate")
            )
              throw err;
          }
          const missing = batch.filter((m) => !pairs.has(m));
          if (missing.length)
            try {
              await request(missing, true);
            } catch (err) {
              if (
                controller.signal.aborted ||
                (err instanceof Error && err.message === "rate")
              )
                throw err;
            }
        }
        if (controller.signal.aborted) return;
        const at = Date.now();
        if (remember)
          rememberQuotes((old) => {
            const next = Object.fromEntries(
              Object.entries(old).filter(([, v]) => at - v.at < 65000),
            );
            for (const [mint, pair] of pairs)
              if (pair.marketCap != null)
                next[mint] = { pair, at, dir: 0, price: Number(pair.priceUsd) };
            return next;
          });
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
        if (!pairs.size) throw Error();
        errors = 0;
        setStatus(pairs.size === keys.length ? "Live" : "Partial");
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
  }, [key, remember]);
  return { ticks, status, recent };
}
