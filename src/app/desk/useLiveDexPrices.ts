/** Pure legacy parser retained for fixture coverage; no provider fetch or polling hook. */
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
/** Stored quote age is determined from its actual timestamp, never from browser retrieval. */
export function storedQuoteAge(at:number|null|undefined,now:number):"dated"|"stale"|"unknown"{
  if(at==null||!Number.isFinite(at)||at<=0||!Number.isFinite(now)||at>now)return "unknown";
  return now-at>30*60*1000?"stale":"dated";
}
