import { marketChecks, scoreCard } from "../../lib/rules.mjs";
import { useState } from "react";
const IST_OFFSET_MS = 330 * 60 * 1000;
const clock = (t) => {
  if (!t) return "Pending";
  const d = new Date(Number(t) + IST_OFFSET_MS);
  return Number.isNaN(d.getTime()) ? "Pending" : d.toISOString().slice(11, 16) + " IST";
};
export function Checks({ q }) {
  if (!q) return null;
  const { score, threshold, factors } = scoreCard(q);
  return (
    <div className="audit">
      <p>
        {q.origin || (q.wallets ? "Wallet buy" : "DEX profile")} ·{" "}
        {q.wallets || 0} qualifying wallets
        {q.firstSeen ? " · Seen " + clock(q.firstSeen) : ""}
      </p>
      {marketChecks(q).map((c) => (
        <div key={c.label} className="criterion">
          <b className={c.pass ? "up" : "down"}>{c.pass ? "✓" : "×"}</b>
          <div>
            {c.label}
            <small>{c.target}</small>
          </div>
          <strong>{c.value}</strong>
        </div>
      ))}
      <p>
        Safety · {q.safety || "Not checked"}
        {Number.isFinite(q.rug) ? " · RugCheck " + q.rug + "/100" : ""}
      </p>
      {q.safety === "Passed" && (
        <p>
          Score {score} / {threshold} required · 70 base
          {factors.map(([name, yes]) => (
            <small key={name}>
              {yes ? "+10" : "0"} · {name}
            </small>
          ))}
        </p>
      )}
    </div>
  );
}
export function Scan({ s }) {
  const [group, set] = useState("All");
  const list = s.scan || [];
  const groups = {
    All: list,
    Waiting: list.filter((x) => x.kind === "Wait"),
    Entered: list.filter((x) => x.kind === "Open"),
    Other: list.filter((x) => !["Open", "Wait"].includes(x.kind)),
  };
  return (
    <>
      <h2>
        Entry checks{" "}
        <small>{s.discovery ? clock(s.discovery) : "Pending"}</small>
      </h2>
      <p>
        Keel locks only. Tap a token to see its checks.
        {s.intake && <small>{s.intake.added} new locks · {s.intake.review} held for provenance review</small>}
      </p>
      <div className="groups">
        {Object.entries(groups).map(([k, v]) => (
          <button key={k} aria-pressed={k === group} onClick={() => set(k)}>
            {k} {v.length}
          </button>
        ))}
      </div>
      {!groups[group].length && (
        <article>
          {list.length
            ? "No tokens in this group."
            : "No eligible locks in this scan."}
        </article>
      )}
      {groups[group].map((x) => (
        <details key={x.mint}>
          <summary>
            <strong>{x.symbol}</strong>
            <small>{x.facts.origin}</small>
            <b className={x.kind === "Open" ? "up" : ""}>
              {x.kind === "Open" ? "Entered" : x.kind}
            </b>
          </summary>
          <p>{x.reason}</p>
          {x.facts.previousReason && (
            <p>Previous check · {x.facts.previousReason} {x.facts.previousCode}</p>
          )}
          {Number.isFinite(x.facts.previousLiquidity) && Number.isFinite(x.facts.liq) && (
            <p>Liquidity · ${Math.round(x.facts.previousLiquidity).toLocaleString("en-US")} → ${Math.round(x.facts.liq).toLocaleString("en-US")}</p>
          )}
          {x.facts.quoteCode && <p>Quote · {x.facts.quoteCode.replaceAll("_", " ").toLowerCase()}</p>}
          {x.kind === "Wait" && (
            <p>
              Check {x.facts.attempt} of 4 · {x.retry
                ? "Next eligible " + clock(x.nextCheck)
                : "Review window closed for this lock"}
            </p>
          )}
          <Checks q={x.facts} />
          <a
            href={"https://dexscreener.com/solana/" + x.mint}
            rel="noreferrer"
            target="_blank"
          >
            {x.mint.slice(0, 6)}…{x.mint.slice(-4)} ↗
          </a>
        </details>
      ))}
    </>
  );
}
