import { fmt, money, type Token } from "./model";

// Deterministic desk policy. All citations point to the same frozen detail read.
export function thesis(t: Token, pre: number, samples: number) {
  const cutoff = t.lock && t.lock > 0 ? t.lock * 0.8 : null;
  const gaps = [t.top, t.bundle, t.dev, t.lp, t.mintOff, t.freezeOff].filter(
    (x) => x == null,
  ).length;
  const verdict =
    cutoff == null || t.latest.mc == null
      ? "Unpriced · fallback"
      : t.latest.mc < cutoff
        ? "Below floor"
        : gaps
          ? "Review incomplete"
          : "At or above floor";
  const line = (id: string, text: string) => ({ id, text });
  return {
    Setup: [
      line(
        "before",
        `${pre} recorded tracked buys before lock at ${money(t.lock)}.`,
      ),
    ],
    Evidence: [
      line("count", `${samples} completed captures.`),
      line("after", `${t.tracked} tracked buys since lock.`),
      line("confidence", `Lock confidence ${fmt(t.lockScore)} of 100.`),
      ...(t.latest.liq != null
        ? [line("liq", `Stored liquidity ${money(t.latest.liq)}.`)]
        : []),
      ...(t.latest.holders != null
        ? [line("holders", `${fmt(t.latest.holders)} holders.`)]
        : []),
    ],
    Risks: [
      line("coverage", `${gaps} of 6 safety inputs unavailable.`),
      line(
        "concentration",
        t.top == null
          ? "Top 10 share unavailable · fallback."
          : `Top 10 hold ${fmt(t.top)}%.`,
      ),
    ],
    Invalidation: [
      line(
        "floor",
        cutoff
          ? `Market cap below $${Number(cutoff.toPrecision(12))} (20% desk limit).`
          : "20% limit unavailable · fallback, withhold verdict.",
      ),
    ],
    Verdict: [
      line(
        "current",
        `${verdict} at ${money(t.latest.mc)} · Keel confidence ${t.auto ?? "0 fallback"}/100.`,
      ),
    ],
  };
}
