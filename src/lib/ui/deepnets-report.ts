import { isDnStatus } from "./deepnets";

export const NOTE_MAX = 16000;
export function parseReport(note: string) {
  const t = note.replace(/\r/g, "").trim();
  const status = (
    t.match(/^Flagged as (CLEAN|RISKY|DANGEROUS)\b/im)?.[1] ??
    t.match(/^(CLEAN|RISKY|DANGEROUS)[ \t]*$/im)?.[1]
  )?.toLowerCase();
  if (!isDnStatus(status)) return null;
  const number = (re: RegExp) => {
    const raw = t.match(re)?.[1];
    return raw ? Number(raw.replaceAll(",", "")) : null;
  };
  return {
    status,
    safeLiquidity: /^Liquidity (unsafe|not ok|dangerous)\b/im.test(t)
      ? false
      : /^Liquidity ok\b/im.test(t)
        ? true
        : null,
    risks: number(/(\d+)\s+risks?\b/i),
    holders: number(/([\d,]+)\s+Holders\s+[\d.]+%\s+Top holder/i),
    topHolder: number(/([\d.]+)%\s+Top holder\b/i),
    top10: number(/([\d.]+)%\s+Top 10\b/i),
    network: number(/([\d.]+)%\s*\/\s*\d+\s+Top network/i),
    tagged: number(/([\d.]+)% of supply held by wallets tagged as ruggers/i),
    cluster: number(/together hold ([\d.]+)% of supply/i),
    potential: number(/(\d+)\/10\s+Potential/i),
    mentions: number(/(\d+)\s+Mentions/i),
    age: t.match(/Analyzed\s+(\d+\w* ago)/i)?.[1],
    theme: t.match(/^Token Description\s+([^\n]+)/im)?.[1].slice(0, 450),
  };
}
