import { ChevronDown, Radar } from "lucide-react";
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
        {q.origin || (q.wallets ? "Wallet buy" : "DEX profile")} · {q.wallets || 0} qualifying
        wallets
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
      <p>Safety · {q.safety || "Not checked"}</p>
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
export function DecisionPath({ entry }) {
  const q = entry.facts;
  const checks = marketChecks(q);
  const passed = checks.filter((c) => c.pass).length;
  const { score, threshold } = scoreCard(q);
  const checked = q.safety === "Passed";
  const review =
    entry.kind === "Open"
      ? entry.facts?.aiStatus === "unavailable" || entry.aiStatus === "unavailable"
        ? "Unavailable · fail-open"
        : "Support"
      : entry.kind === "Veto"
        ? "Veto"
        : entry.reason === "Model unavailable"
          ? "Unavailable"
          : entry.digest
            ? "Wait"
            : "Pending";
  const stages = [
    ["Market", passed + "/" + checks.length, passed === checks.length],
    [
      "Safety",
      q.safety === "Safety pending"
        ? "Pending"
        : checked
          ? "Passed"
          : q.safety
            ? "Blocked"
            : "Pending",
      checked,
    ],
    ["Score", checked ? score + "/" + threshold : "Pending", checked && score >= threshold],
    ["AI review", review, review === "Support"],
  ];
  return (
    <div className="agent-path" aria-label="Decision path">
      {stages.map(([label, value, ok]) => (
        <div key={label}>
          <small>{label}</small>
          <b className={ok ? "up" : value === "Pending" ? "not-run" : "needs-check"}>
            {value === "Pending" ? "—" : value}
          </b>
        </div>
      ))}
    </div>
  );
}
export function Scan({ s, now }) {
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
        Entry checks <small>{s.discovery ? clock(s.discovery) : "Pending"}</small>
      </h2>
      <p>
        Keel locks only. Select a token to inspect its checks.
        {s.intake && (
          <small className="held-count">
            {s.intake.added} new locks · {s.intake.review} held for provenance review
          </small>
        )}
      </p>
      <div className="groups">
        {Object.entries(groups).map(([k, v]) => (
          <button key={k} aria-pressed={k === group} onClick={() => set(k)}>
            {k} {v.length}
          </button>
        ))}
      </div>
      {!groups[group].length && (
        <article className="agent-empty">
          <Radar size={28} />
          {list.length ? "No tokens in this group." : "No eligible locks in this scan."}
        </article>
      )}
      {groups[group].map((x) => (
        <details className="token-row" key={x.mint + ":" + x.facts.lockId}>
          <summary>
            <span
              className="token-icon"
              style={{ "--hue": [169, 201, 255, 36, 322][(x.symbol || x.mint).charCodeAt(0) % 5] }}
            >
              {(x.symbol || x.mint).slice(0, 2).toUpperCase()}
            </span>
            <span className="token-name">
              <strong>{x.symbol || x.mint.slice(0, 6)}</strong>
              <small>{x.reason}</small>
            </span>
            <span className="check-meter" aria-label="Market checks passed">
              {marketChecks(x.facts).map((c) => (
                <i key={c.label} title={c.label} className={c.pass ? "passed" : ""} />
              ))}
              <small>{marketChecks(x.facts).filter((c) => c.pass).length} / 7 checks</small>
            </span>
            <b className="decision" data-state={x.kind}>
              {x.kind === "Open" ? "Entered" : x.kind}
            </b>
            <ChevronDown size={16} />
          </summary>
          <DecisionPath entry={x} />
          {x.facts.previousReason && (
            <p>
              Previous check · {x.facts.previousReason} {x.facts.previousCode}
            </p>
          )}
          {Number.isFinite(x.facts.previousLiquidity) && Number.isFinite(x.facts.liq) && (
            <p>
              Liquidity · ${Math.round(x.facts.previousLiquidity).toLocaleString("en-US")} → $
              {Math.round(x.facts.liq).toLocaleString("en-US")}
            </p>
          )}
          {x.facts.quoteCode && (
            <p>Quote · {x.facts.quoteCode.replaceAll("_", " ").toLowerCase()}</p>
          )}
          {x.kind === "Expired" && <p>Review window closed · {x.facts.attempt} checks</p>}
          {x.kind === "Wait" && (
            <p>
              Check {x.facts.attempt} of {x.maxAttempts ?? 4} ·{" "}
              {x.retry
                ? "Next eligible " + clock(x.nextCheck)
                : "Review window closed for this lock"}
            </p>
          )}
          <Checks q={x.facts} />
          <a href={"https://dexscreener.com/solana/" + x.mint} rel="noreferrer" target="_blank">
            {x.mint.slice(0, 6)}…{x.mint.slice(-4)} ↗
          </a>
        </details>
      ))}
    </>
  );
}
