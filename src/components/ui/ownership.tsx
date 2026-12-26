import type { ownership } from "@/lib/ui/ownership.mjs";
export type Facts = Awaited<ReturnType<typeof ownership>>;
const pct = (v: number | null) =>
  v == null ? "Unavailable" : v.toFixed(2) + "%";
export function Ownership({ data: d }: { data: Facts }) {
  return (
    <section
      aria-label="Ownership and primary liquidity"
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: "8px 18px",
        padding: "12px 0",
        fontSize: 13,
      }}
    >
      <span>
        Holders ({d.holderSource ?? "Unavailable"}){" "}
        {d.holders?.toLocaleString("en-US")}
      </span>
      <span>GMGN top 10 {pct(d.top10)}</span>
      <span>GMGN insider (composite) {pct(d.insiderPct)}</span>
      <span title="Estimate from reported top accounts excluding known pools and vaults">
        Largest non-pool (est.) {pct(d.largestNonPoolPct)}
      </span>
      <span title={d.primaryPool ?? undefined}>
        Primary LP lock {pct(d.primaryLpLockPct)}
      </span>
      <span>
        Primary liquidity{" "}
        {d.primaryLiqUsd == null
          ? "Unavailable"
          : "$" + d.primaryLiqUsd.toLocaleString("en-US")}
      </span>
    </section>
  );
}
