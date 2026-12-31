import { fmt, money, clock, pct, change, type Token } from "./model";
import type { Evidence } from "./replay";
export function thesis(t: Token, pre: number, samples: number, e: Evidence) {
  const floor = t.lock && t.lock > 0 ? t.lock * 0.8 : null;
  const line = (id: string, text: string) => ({ id, text });
  const gaps = [t.top, t.bundle, t.dev, t.lp, t.mintOff, t.freezeOff].filter(
    (x) => x == null,
  ).length;
  return {
    Setup: [
      line(
        "before",
        `${pre} sampled buy receipts before lock · ${money(t.lock)} at ${clock(t.at)} IST.`,
      ),
    ],
    Evidence: [
      line(
        "confidence",
        `Confidence ${fmt(t.lockScore)} → ${fmt(t.auto)} / 100.`,
      ),
      e
        ? line(
            "low",
            `Sampled low ${money(e.low.mc)} (${pct(change(e.low.mc, t.lock))}) at ${clock(e.low.at)}.`,
          )
        : line("count", `${samples} captures, 0 usable market paths.`),
      e?.reclaim
        ? line(
            "reclaim",
            `Lock MC observed again at ${clock(e.reclaim.at)} at ${money(e.reclaim.mc)}.`,
          )
        : line("after", `${t.tracked} sampled buy receipts since lock.`),
      e?.prior && e.depth !== null
        ? line(
            "trend",
            `${e.last.source} · ${Math.round((e.last.at - e.prior.at) / 60000)} min · MC ${pct(e.delta)}, liquidity ${pct(e.depth)}.`,
          )
        : line(
            "liq",
            `Liquidity ${money(t.latest.liq)} · 30 min comparison unavailable.`,
          ),
      ...(t.lockLp != null
        ? [line("lp", `Lock capture reported ${fmt(t.lockLp)}% LP locked.`)]
        : []),
    ],
    Risks: [
      e
        ? line(
            "peak",
            `${pct(e.dd)} from sampled peak ${money(e.high.mc)} · ${e.holes} gaps over 30 min.`,
          )
        : line("coverage", `${gaps} of 6 safety checks unavailable.`),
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
        floor
          ? `Below $${Number(floor.toFixed(2))} (80% of lock) · ${e?.breach ? "breach seen " + clock(e.breach.at) : "no breach in retained sample"}.`
          : "80% floor unavailable · fallback.",
      ),
    ],
    Verdict: [
      line(
        "current",
        `${e?.phase ?? "Insufficient data"} · stored MC ${money(t.latest.mc)} · Keel ${t.auto ?? "unavailable"}/100.`,
      ),
    ],
  };
}
